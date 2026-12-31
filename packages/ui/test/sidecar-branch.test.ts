import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadWorkspaceRegistry, recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import { CodexDesktopAdapter } from '@session-tree/adapter-codex/desktop';
import { switchDesktop } from '../../mcp-server/src/web/desktop.js';
import {
  SessionTreeStore,
  addRootNode,
  bindSessionToNode,
  branchChildNode,
  createEmptyTree,
  markSessionsDeleted,
  updateNode,
} from '@session-tree/core';

type Route = (body: Record<string, unknown>) => Promise<{
  ok: boolean;
  nodeId?: string;
  newSessionId?: string;
  displayCode?: string;
  error?: string;
  etag?: string;
}>;
const routes = new Map<string, Route>();
vi.mock('../../mcp-server/src/web/desktop.js', () => ({
  switchDesktop: vi.fn(async () => ({ status: 'accepted', message: 'ok' })),
}));
vi.mock('sidecar_sdk', () => ({
  SidecarApp: class {
    config = { conversationId: 'unrelated-chat' };
    page() {}
    api(path: string, handler: Route) { routes.set(path, handler); }
    run() {}
  },
  Response: class {},
}));

describe('Sidecar branch actions', () => {
  let temp: string;
  let store: SessionTreeStore;
  let parentNodeRef: string;
  let request: Record<string, string>;
  const calls: { method: string; body: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    temp = await mkdtemp(join(tmpdir(), 'st-panel-'));
    vi.stubEnv('PLUGIN_DATA', join(temp, 'plugin'));
    vi.stubEnv('ANTIGRAVITY_LS_ADDRESS', '');
    vi.stubEnv('ANTIGRAVITY_CSRF_TOKEN', '');
    // Only the installed bundle uses a live reload timer.
    vi.useFakeTimers({ toFake: ['setInterval'] });
    try {
      await import('../src/sidecar-server.js');
    } finally {
      vi.useRealTimers();
    }
    vi.stubEnv('ANTIGRAVITY_LS_ADDRESS', 'localhost:12345');
    vi.stubEnv('ANTIGRAVITY_CSRF_TOKEN', 'test');
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(temp, { recursive: true, force: true });
  });

  beforeEach(async () => {
    calls.length = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const method = url.split('/').pop()!;
      const body = JSON.parse(String(init.body));
      calls.push({ method, body });
      if (method === 'ForkConversation') {
        return Response.json({ newCascadeId: 'new-child', newProjectId: 'selected-project' });
      }
      if (method === 'CreateConversation') {
        return Response.json({ conversation: { id: 'new-child', metadata: { projectId: body.projectId } } });
      }
      return Response.json({ id: body.conversationId });
    });
    store = new SessionTreeStore(await mkdtemp(join(temp, 'workspace-')));
    const root = addRootNode(createEmptyTree('Research'), {
      title: 'Parent', question: 'Original question', contextSummary: 'Initial assumptions',
      session: {
        agentType: 'antigravity', sessionId: 'selected-parent', role: 'primary', status: 'active',
        projectId: 'selected-project', environmentId: 'selected-env', boundAt: new Date().toISOString(),
      },
    });
    parentNodeRef = root.node.id;
    const { doc } = updateNode(root.doc, {
      nodeId: parentNodeRef, status: 'parked', conclusionSummary: 'Prior finding',
      appendNotes: ['Important observation'], references: [{ path: 'result.md' }],
    });
    await store.save(doc);
    request = { workspacePath: store.workspacePath, parentNodeRef, question: 'Next question?' };
  });

  it('saves the complete shared editor and rejects stale edits and subtree deletions', async () => {
    const before = (await store.load())!;
    const original = before.nodes[parentNodeRef]!;
    const target = { workspacePath: store.workspacePath, treeId: before.treeId, nodeRef: parentNodeRef };
    const edit = routes.get('/api/update-node')!;
    const remove = routes.get('/api/delete-node')!;
    const input = {
      ...target, updatedAt: original.updatedAt, title: 'Updated title', question: 'Revised question',
      conclusionSummary: 'Result', appendNote: 'New experiment', status: 'resolved',
    };
    expect(await edit({ ...input, treeId: 'wrong-tree' })).toMatchObject({ ok: false });
    expect(await edit(input)).toMatchObject({ ok: true });
    const after = (await store.load())!;
    expect(after.nodes[parentNodeRef]).toMatchObject({
      title: 'Updated title', question: 'Revised question', status: 'resolved',
      conclusionSummary: 'Result', notes: ['Important observation', 'New experiment'],
    });
    expect(await edit({ ...input, updatedAt: 'stale', title: 'Would overwrite' }))
      .toMatchObject({ ok: false, error: expect.stringContaining('其他客户端') });
    expect(await remove({ ...target, revision: before.revision })).toMatchObject({ ok: false });
    expect(await remove({ ...target, revision: after.revision, treeId: 'wrong-tree' })).toMatchObject({ ok: false });
    expect(await store.load()).toEqual(after);
    expect(await remove({ ...target, revision: after.revision })).toMatchObject({ ok: true });
    expect((await store.load())!.nodes[parentNodeRef]).toBeUndefined();
  });

  it('forks the selected parent and sends only the question even when another chat is open', async () => {
    const question = '如何推广这个结果？\n' + '保留完整问题'.repeat(12);
    const result = await routes.get('/api/branch-subquestion')!({
      ...request, question, conversationId: 'unrelated-chat',
    });
    expect(result).toMatchObject({ ok: true, displayCode: '1.1', newSessionId: 'new-child' });
    expect(calls.map(c => c.method)).toEqual(['ForkConversation', 'UpdateConversation', 'UpdateConversation']);
    expect(calls[0]!.body).toEqual({
      sourceCascadeId: 'selected-parent', forkAtStepIndex: -1,
      targetForkWorkspace: 'FORK_TARGET_CURRENT_WORKSPACE', items: [{ text: question }],
    });
    expect(calls[1]!.body).toMatchObject({
      conversationId: 'new-child',
      annotations: { title: expect.stringMatching(/^\[1\.1\] 如何推广这个结果？ .*…$/) },
    });
    expect(JSON.stringify(calls)).not.toContain('unrelated-chat');
    const saved = (await store.load())!;
    expect(saved.nodes[parentNodeRef]!.status).toBe('parked');
    expect(saved.nodes[result.nodeId!]).toMatchObject({
      parentId: parentNodeRef, question, contextSummary: '',
      sessions: [{ sessionId: 'new-child', projectId: 'selected-project', environmentId: 'selected-env' }],
    });
    expect(await readFile(store.markdownPath, 'utf8')).toContain('conversation://new-child');
  });

  it('routes a Codex fork from the panel to the current thread and opens it outside Antigravity', async () => {
    await store.transact(doc => {
      const bound = bindSessionToNode(doc!, { nodeId: parentNodeRef, binding: { agentType: 'codex', sessionId: 'codex-parent' } });
      return { doc: bound.doc, result: undefined };
    });
    const fork = vi.spyOn(CodexDesktopAdapter.prototype, 'forkSession').mockResolvedValue({
      created: true, session: {
        agentType: 'codex', sessionId: 'codex-child', boundAt: new Date().toISOString(), status: 'active', role: 'primary',
      },
    });
    const create = vi.spyOn(CodexDesktopAdapter.prototype, 'createChildSession').mockRejectedValue(new Error('unexpected create'));
    try {
      const res = await routes.get('/api/branch-subquestion')!({ ...request, agent: 'codex' });
      expect(res).toMatchObject({ ok: true, agent: 'codex', newSessionId: 'codex-child' });
      expect(fork).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        parentSessionId: 'codex-parent', initialPrompt: request.question,
      }));
      expect(switchDesktop).toHaveBeenCalledExactlyOnceWith('codex', 'codex-child');
      expect(create).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
    } finally {
      fork.mockRestore();
      create.mockRestore();
    }
  });

  it('opens and restores a historical chat separately and then forks only the restored current chat', async () => {
    await store.transact(doc => {
      const bound = bindSessionToNode(doc!, { nodeId: parentNodeRef, binding: { agentType: 'codex', sessionId: 'live-codex' } });
      return { doc: bound.doc, result: undefined };
    });
    const before = (await store.load())!;
    const args = { workspacePath: store.workspacePath, nodeRef: parentNodeRef,
      treeId: before.treeId, agent: 'antigravity', sessionId: 'selected-parent' };
    expect(await routes.get('/api/session')!({ ...args, action: 'open' }))
      .toMatchObject({ ok: true, newSessionId: 'selected-parent' });
    expect(await store.load()).toEqual(before);
    expect(await routes.get('/api/session')!({ ...args, action: 'restore' })).toMatchObject({ ok: true });
    expect(await routes.get('/api/branch-subquestion')!(request)).toMatchObject({ ok: true });
    expect(calls[0]).toMatchObject({ method: 'ForkConversation', body: { sourceCascadeId: 'selected-parent' } });
    expect((await store.load())!.nodes[parentNodeRef]).toMatchObject({
      status: 'parked', sessions: [{ status: 'active', projectId: 'selected-project' }, { status: 'historical' }],
    });
  });

  it('never treats a Codex thread as an Antigravity jump target or current chat', async () => {
    const nodeId = await store.transact((doc) => {
      const child = branchChildNode(doc!, {
        parentId: parentNodeRef, title: 'Codex', question: 'External thread', contextSummary: '',
      });
      const bound = bindSessionToNode(child.doc, {
        nodeId: child.node.id,
        binding: { agentType: 'codex', sessionId: 'unrelated-chat', openUri: 'codex://threads/unrelated-chat' },
      });
      return { doc: bound.doc, result: child.node.id };
    });
    const snapshot = await routes.get('/api/tree')!({
      workspace: store.workspacePath, conversationId: 'unrelated-chat', forceReconcile: '1',
    });
    expect(snapshot).toMatchObject({
      activeNodeId: null,
      nodeUiMeta: {
        [nodeId]: { activeSessionId: null, openUri: null, sessionDeleted: false },
      },
    });
    expect(JSON.stringify(calls)).not.toContain('unrelated-chat');
  });

  it('finds a newly registered tree during polling, fixes a stale scratch mapping and allows manual browsing', async () => {
    const pluginDataDir = join(temp, 'plugin');
    const scratch = await mkdtemp(join(temp, 'scratch-'));
    const conversationId = 'web-project-session';
    await store.transact((doc) => {
      const bound = bindSessionToNode(doc!, {
        nodeId: parentNodeRef, binding: { agentType: 'antigravity', sessionId: conversationId },
      });
      return { doc: bound.doc, result: undefined };
    });
    const tree = routes.get('/api/tree')!;
    const parameters = { conversationId, workspaceUris: pathToFileURL(scratch).href };
    await recordWorkspaceContext({ pluginDataDir, workspacePath: scratch, conversationId });
    const before = await tree(parameters);
    expect(before).toMatchObject({ workspacePath: scratch, tree: null });
    await recordWorkspaceContext({ pluginDataDir, workspacePath: store.workspacePath });
    const after = await tree({ ...parameters, etag: before.etag! });
    expect(after).toMatchObject({
      unchanged: false, workspacePath: store.workspacePath, activeNodeId: parentNodeRef,
      knownWorkspaces: expect.arrayContaining([
        expect.objectContaining({ path: scratch, hasTree: false }),
        expect.objectContaining({ path: store.workspacePath, hasTree: true }),
      ]),
    });
    expect(loadWorkspaceRegistry(pluginDataDir).conversationToWorkspace[conversationId]).toBe(store.workspacePath);
    expect(await tree({ ...parameters, workspace: scratch })).toMatchObject({ workspacePath: scratch });
    expect(loadWorkspaceRegistry(pluginDataDir).conversationToWorkspace[conversationId]).toBe(store.workspacePath);
    expect(await tree(parameters)).toMatchObject({ workspacePath: store.workspacePath });
  });

  it('registers a manual attachment so another conversation can switch back to its tree', async () => {
    const conversationId = 'manually-attached';
    expect(await routes.get('/api/bind-session')!({
      workspacePath: store.workspacePath, nodeRef: parentNodeRef, conversationId,
    })).toMatchObject({ ok: true });
    const scratch = await mkdtemp(join(temp, 'scratch-'));
    const tree = routes.get('/api/tree')!;
    const workspaceUris = pathToFileURL(scratch).href;
    expect(await tree({ conversationId: 'fresh-chat', workspaceUris })).toMatchObject({ workspacePath: scratch });
    expect(await tree({ conversationId, workspaceUris })).toMatchObject({
      workspacePath: store.workspacePath, activeNodeId: parentNodeRef,
    });
  });

  it.each(['deleted', 'unbound'])('can branch from a %s parent without rebinding the current chat', async (kind) => {
    const parent = await store.transact((doc) => {
      if (kind === 'deleted') {
        return { doc: markSessionsDeleted(doc!, ['selected-parent']).doc, result: parentNodeRef };
      }
      const child = branchChildNode(doc!, {
        parentId: parentNodeRef, title: 'Pending', question: 'Unbound', contextSummary: '',
      });
      return { doc: child.doc, result: child.node.id };
    });
    const result = await routes.get('/api/branch-subquestion')!({ ...request, parentNodeRef: parent });
    expect(result).toMatchObject({ ok: true, displayCode: kind === 'deleted' ? '1.1' : '1.1.1' });
    expect(calls[0]!.method).toBe('CreateConversation');
    expect(calls[0]!.body).toMatchObject({ projectId: 'selected-project', environmentId: 'selected-env' });
    const prompt = (calls[0]!.body.prompt as { text: string }[])[0]!.text;
    expect(prompt).toContain('Next question?');
    if (kind === 'deleted') {
      for (const value of ['Original question', 'Initial assumptions', 'Prior finding', 'Important observation', 'result.md']) {
        expect(prompt).toContain(value);
      }
    } else {
      expect(prompt).toContain('Unbound');
      expect(prompt).not.toContain('Original question');
    }
    expect(calls.some(c => c.method === 'ForkConversation')).toBe(false);
    expect((await store.load())!.nodes[result.nodeId!]!.parentId).toBe(parent);
  });

  it('rejects stale requests and never falls back to creating a chat after a failed fork', async () => {
    const branch = routes.get('/api/branch-subquestion')!;
    const before = await store.load();
    expect((await branch({ ...request, question: '   ' })).ok).toBe(false);
    expect((await branch({ ...request, parentNodeRef: 'gone' })).ok).toBe(false);
    expect((await branch({ ...request, treeId: 'another-tree' })).ok).toBe(false);
    expect(calls).toHaveLength(0);
    const fail = vi.fn(async () => new Response('Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fail);
    expect(await branch(request)).toMatchObject({ ok: false, error: expect.stringContaining('原生 Fork') });
    expect(fail).toHaveBeenCalledTimes(1);
    expect(await store.load()).toEqual(before);
  });

  it('still attaches an existing chat without creating another one', async () => {
    const result = await routes.get('/api/branch-current')!({ ...request, title: 'Existing' });
    expect(result.ok).toBe(true);
    expect(calls.some((call) => ['CreateConversation', 'ForkConversation'].includes(call.method))).toBe(false);
    const doc = (await store.load())!;
    const childId = doc.nodes[parentNodeRef]!.childIds[0]!;
    expect(doc.nodes[childId]!.sessions[0]!.sessionId).toBe('unrelated-chat');
  });

  it('pre-extracts 0-token summaries via /api/summarize-node and degrades gracefully for unbound nodes', async () => {
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const method = url.split('/').pop()!;
      const body = JSON.parse(String(init.body));
      calls.push({ method, body });
      if (method === 'GetCascadeTrajectory') {
        return Response.json({
          trajectory: {
            steps: [
              { userInput: { userResponse: '侧栏问题验证' } },
              { plannerResponse: { response: '已验证稀疏注意力在 Top-8% 下精度无损。' } },
            ],
          },
        });
      }
      return Response.json({ id: body.conversationId });
    });

    const before = (await store.load())!;
    const summarize = routes.get('/api/summarize-node')!;
    const activeRes = await summarize({
      workspacePath: store.workspacePath,
      treeId: before.treeId,
      nodeRef: parentNodeRef,
    });
    expect(activeRes).toEqual({
      ok: true,
      summary: '需求：侧栏问题验证\n进展：已验证稀疏注意力在 Top-8% 下精度无损。',
      agent: 'antigravity',
      hasSession: true,
    });

    const unboundChildId = await store.transact((doc) => {
      const child = branchChildNode(doc!, {
        parentId: parentNodeRef,
        title: 'Unbound child',
        question: 'No chat yet',
        contextSummary: '',
      });
      return { doc: child.doc, result: child.node.id };
    });
    const unboundRes = await summarize({
      workspacePath: store.workspacePath,
      treeId: before.treeId,
      nodeRef: unboundChildId,
    });
    expect(unboundRes).toEqual({
      ok: true,
      summary: '',
      agent: null,
      hasSession: false,
    });
  });
});
