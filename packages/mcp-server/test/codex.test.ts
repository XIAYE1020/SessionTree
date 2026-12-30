import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AntigravityAdapter } from '@session-tree/adapter-antigravity';
import { CodexAdapter, processCodexHook } from '@session-tree/adapter-codex';
import {
  SessionTreeStore,
  findNodeBySessionId,
  getLatestSession,
  type NavigationGuide,
  type QuestionNode,
} from '@session-tree/core';
import { createSessionTreeMcpServer } from '../src/server.js';
import release from '../../../package.json' with { type: 'json' };
import { SessionTreeService } from '../src/service.js';

describe('Codex desktop and CLI', () => {
  let workspacePath: string;
  let store: SessionTreeStore;
  let service: SessionTreeService;
  const parentId = '11111111-1234-4321-8888-123456abcdef';
  const childId = '22222222-1234-4321-8888-123456abcdef';
  const root = { title: '主线', question: '原问题', currentSessionId: parentId };
  const child = { title: '子问题', question: "变量 & $(echo 'test')", parentNodeRef: '1' };

  beforeEach(async () => {
    workspacePath = await mkdtemp(join(tmpdir(), 'st test (研究) & #'));
    await mkdir(join(workspacePath, '.git'));
    store = new SessionTreeStore(workspacePath);
    service = new SessionTreeService(new CodexAdapter());
  });
  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true });
  });

  it('retains explicit deferred branches by stable ID even after renumbering, then returns to the parent', async () => {
    await service.createRoot({ workspacePath, ...root });
    await service.branchSubquestion({ workspacePath, ...child, spawnSession: false, title: '先删除这个节点' });
    const branch = await service.branchSubquestion({ workspacePath, ...child, spawnSession: false });
    const node = branch.data.node as QuestionNode;
    expect(node.sessions).toEqual([]);
    expect(branch.data.spawnedSession).toBeNull();
    expect(branch.data.spawnError).toBeNull();
    expect(branch.data.bootstrapPrompt).not.toContain('$session-tree:back');
    expect(branch.markdown).not.toContain('Antigravity');
    const nav = branch.data.navigation as NavigationGuide;
    const url = new URL(nav.openUri!);
    expect(url.host).toBe('new');
    expect(url.searchParams.get('path')).toBe(workspacePath);
    expect(url.searchParams.get('prompt')).toBe(`$session-tree:tree resume ${node.id}`);
    expect(nav.cliCommand).toBe(`codex '${nav.startPrompt}'`);
    expect(JSON.stringify(nav)).not.toContain('echo');
    expect(node.displayCode).toBe('1.2');
    await service.deleteTreeNode({ workspacePath, nodeRef: '1.1' });
    const cwd = join(workspacePath, 'src');
    await mkdir(cwd);
    const launch = {
      cwd, hook_event_name: 'UserPromptSubmit', session_id: childId, prompt: nav.startPrompt,
    };
    const results = await Promise.all([processCodexHook(launch), processCodexHook(launch)]);
    expect(results.filter((r) => 'hookSpecificOutput' in r)).toHaveLength(1);
    expect(JSON.stringify(results)).toContain('原问题');
    expect(JSON.stringify(results)).toContain(child.question);
    expect(JSON.stringify(results)).not.toContain('$session-tree:back');
    const bound = (await store.load())!.nodes[node.id]!;
    expect(bound.sessions).toMatchObject([{ agentType: 'codex', sessionId: childId, role: 'primary' }]);
    const start = await processCodexHook({ cwd, hook_event_name: 'SessionStart', session_id: childId });
    expect(start).toMatchObject({ hookSpecificOutput: {
      hookEventName: 'SessionStart', additionalContext: expect.stringContaining(node.id),
    } });
    const result = await service.resolveNode({
      workspacePath, currentSessionId: childId, status: 'resolved', conclusionSummary: '可复现',
      references: [{ path: 'analysis.md' }],
    });
    expect(result.data.parentNavigation).toMatchObject({
      openUri: `codex://threads/${parentId}`, cliCommand: `codex resume ${parentId}`,
    });
    const parentPrompt = { cwd, hook_event_name: 'UserPromptSubmit', session_id: parentId };
    const progress = await processCodexHook(parentPrompt);
    expect(progress).toMatchObject({ hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit', additionalContext: expect.stringContaining('可复现'),
    } });
    expect(JSON.stringify(progress)).toContain('analysis.md');
    expect(await processCodexHook(parentPrompt)).toEqual({});
    expect((await service.getTree({ workspacePath, currentSessionId: parentId })).markdown)
      .toContain(`codex resume ${childId}`);
  });

  it('supports manual continuation through the actual MCP schemas without a trusted hook', async () => {
    const adapter = new CodexAdapter();
    const caps = adapter.getCapabilities();
    vi.spyOn(adapter, 'getCapabilities').mockReturnValue({ ...caps, canCreateSession: true, canForkSession: true });
    const fork = vi.spyOn(adapter, 'forkSession').mockResolvedValue({ created: true, session: {
      agentType: 'codex', sessionId: childId, role: 'primary', status: 'active', boundAt: new Date().toISOString(),
    } });
    const navigate = vi.fn(async () => ({ status: 'accepted' as const, message: 'ok' }));
    const server = createSessionTreeMcpServer(service, { adapter: () => adapter, navigate });
    const client = new Client({ name: 'codex-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    try {
      expect(client.getServerVersion()).toMatchObject({ name: 'session-tree', version: release.version });
      const tools = (await client.listTools()).tools;
      expect(tools).toHaveLength(9);
      expect(JSON.stringify(tools)).not.toMatch(/Antigravity|conversation:\/\/|user_information|spawnSession/);
      const call = (name: string, params: Record<string, unknown>) =>
        client.callTool({ name, arguments: { workspacePath, ...params } });
      expect((await call('st_create_root', root)).structuredContent).toMatchObject({
        node: { sessions: [{ agentType: 'codex', openUri: `codex://threads/${parentId}` }] },
      });
      expect((await call('st_branch_subquestion', child)).structuredContent).toMatchObject({
        node: { displayCode: '1.1', contextSummary: '', sessions: [{ sessionId: childId }] },
        navigation: { cliCommand: 'codex resume ' + childId },
      });
      expect(fork).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ parentSessionId: parentId, initialPrompt: child.question }));
      expect(navigate).toHaveBeenCalledExactlyOnceWith('codex', childId);
      expect((await call('st_bind_session', { nodeRef: '1.1', sessionId: childId })).structuredContent)
        .toMatchObject({ replayPrompt: expect.stringContaining(child.question) });
      expect((await call('st_update_node', { currentSessionId: childId, appendNotes: ['笔记'] }))
        .structuredContent).toMatchObject({ node: { notes: ['笔记'] } });
      expect((await call('st_resolve_node', {
        currentSessionId: childId, status: 'parked', conclusionSummary: '待验证',
      })).isError).toBeFalsy();
      expect((await call('st_get_tree', { currentSessionId: parentId })).structuredContent)
        .toMatchObject({ newlySyncedChildren: [{ conclusionSummary: '待验证' }] });
      expect((await call('st_get_node_context', { currentSessionId: parentId })).structuredContent)
        .toMatchObject({ replayPrompt: expect.stringContaining('待验证') });
      expect((await call('st_bind_session', { nodeRef: '1', sessionId: 'bad; echo 1' })).isError).toBe(true);
      expect((await call('st_delete_node', { nodeRef: '1.1' })).isError).toBeFalsy();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('uses the caller to locate the node across agents and rejects a stale caller summary', async () => {
    const codex = Object.assign(new CodexAdapter(), {
      summarizeSession: vi.fn(async () => '当前线程的进度'),
    });
    const agy = new AntigravityAdapter();
    const create = vi.spyOn(agy, 'createChildSession').mockResolvedValue({ created: true, session: {
      agentType: 'antigravity', sessionId: 'new-agy', role: 'primary', status: 'active', boundAt: new Date().toISOString(),
    } });
    const navigate = vi.fn(async () => ({ status: 'accepted' as const, message: 'ok' }));
    const server = createSessionTreeMcpServer(service, {
      adapter: host => host === 'codex' ? codex : agy, navigate, onAntigravityActivity: async () => {},
    });
    const client = new Client({ name: 'codex-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name,
      arguments: { workspacePath, openDesktop: false, ...args },
    });
    try {
      await service.createRoot({ workspacePath, ...root });
      const branch = await call('st_branch_subquestion', {
        title: child.title, question: child.question, targetAgent: 'antigravity', currentSessionId: parentId,
        contextSummary: '来自当前用户的摘要',
      });
      expect(branch.structuredContent).toMatchObject({ node: { displayCode: '1.1' } });
      expect(create.mock.calls[0]![0].initialPrompt).toContain('来自当前用户的摘要');
      expect(codex.summarizeSession).not.toHaveBeenCalled();
      await service.bindSession({ workspacePath, sessionId: 'new-parent', nodeRef: '1' });
      create.mockResolvedValueOnce({ created: true, session: { agentType: 'antigravity', sessionId: 'agy-2',
        role: 'primary', status: 'active', boundAt: new Date().toISOString() } });
      const switched = await call('st_manage_session', { action: 'switch', targetAgent: 'antigravity',
        nodeRef: '1', currentSessionId: parentId, contextSummary: '过时的历史摘要' });
      expect(switched.structuredContent).toMatchObject({ session: { sessionId: 'agy-2' } });
      expect(codex.summarizeSession).toHaveBeenCalledExactlyOnceWith('new-parent');
      expect(create.mock.calls[1]![0].initialPrompt).not.toContain('过时的历史摘要');
      const restored = await call('st_manage_session', { action: 'restore', targetAgent: 'codex',
        nodeRef: '1', sessionId: parentId });
      expect(restored.structuredContent).toMatchObject({ navigation: { cliCommand: 'codex resume ' + parentId } });
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('keeps host navigation, liveness and sync independent even for colliding session IDs', async () => {
    const adapter = new AntigravityAdapter();
    vi.spyOn(adapter, 'getSessionInfo').mockResolvedValue(null);
    const meta = vi.spyOn(adapter, 'updateSessionMeta').mockResolvedValue(true);
    const liveness = vi.spyOn(adapter, 'checkSessionLiveness').mockResolvedValue('alive');
    const agy = new SessionTreeService(adapter);
    await agy.createRoot({ workspacePath, ...root });
    const branch = await service.branchSubquestion({
      workspacePath, ...child, existingChildSessionId: childId,
    });
    expect(branch.data.navigation).toMatchObject({ openUri: `codex://threads/${childId}` });
    const result = await service.resolveNode({
      workspacePath, status: 'resolved', conclusionSummary: '共享结论', currentSessionId: childId,
    });
    expect(result.data.parentNavigation).toMatchObject({ canDirectJump: true, openUri: 'conversation://' + parentId });
    expect((await service.getTree({ workspacePath, currentSessionId: parentId })).data.activeNodeId)
      .toBeNull();
    await service.bindSession({ workspacePath, sessionId: 'codex-root', nodeRef: '1' });
    const md = await readFile(store.markdownPath, 'utf8');
    expect(md).toContain('codex://threads/codex-root');
    expect(md).toContain(`conversation://${parentId}`);
    const views = await Promise.all([
      service.getTree({ workspacePath, currentSessionId: 'codex-root' }),
      agy.getTree({ workspacePath, currentSessionId: parentId }),
    ]);
    expect(views[0]!.data.newlySyncedChildren).toHaveLength(1);
    expect(views[1]!.data.newlySyncedChildren).toHaveLength(0);
    expect(views[1]!.data.historicalNodeId).toBeTruthy();
    expect(views[0]!.markdown).not.toContain('conversation://');
    expect(views[1]!.markdown).toContain('codex://threads/codex-root');
    expect(liveness).not.toHaveBeenCalled();
    await service.bindSession({ workspacePath, sessionId: parentId, nodeRef: '1.1' });
    meta.mockClear();
    await agy.updateNodeDetails({ workspacePath, nodeRef: '1.1', title: '新标题' });
    expect(meta).not.toHaveBeenCalled();
    liveness.mockResolvedValue('deleted');
    const { doc } = await agy.reconcileSessions(workspacePath);
    expect(findNodeBySessionId(doc!, parentId, false, 'antigravity')).toBeNull();
    const codexNode = findNodeBySessionId(doc!, parentId, false, 'codex')!;
    expect(codexNode.displayCode).toBe('1.1');
    expect(getLatestSession(codexNode, 'antigravity')).toBeUndefined();
    expect(adapter.buildNavigationGuide(codexNode).canDirectJump).toBe(false);
    expect((await service.getTree({ workspacePath, currentSessionId: 'codex-root' })).data.newlySyncedChildren)
      .toEqual([]);
  });

  it('blocks historical fork notices and sync, and returns conclusions to the new current parent', async () => {
    await service.createRoot({ workspacePath, ...root });
    const branch = await service.branchSubquestion({ workspacePath, ...child, existingChildSessionId: childId });
    const rootNode = branch.data.parent as QuestionNode;
    await service.bindSession({ workspacePath, sessionId: 'new-parent', nodeRef: '1' });
    await expect(service.branchSubquestion({ workspacePath, ...child, currentSessionId: parentId, existingChildSessionId: 'stale' }))
      .rejects.toThrow('未自动登记');
    const result = await service.resolveNode({ workspacePath, currentSessionId: childId, status: 'resolved', conclusionSummary: '唯一结论' });
    expect(result.data.parentNavigation).toMatchObject({ cliCommand: 'codex resume new-parent' });
    const snapshot = await store.load();
    const historical = { hook_event_name: 'UserPromptSubmit', session_id: parentId, cwd: workspacePath };
    expect(await processCodexHook({ ...historical, prompt: '$session-tree:tree resume ' + rootNode.id })).toEqual({});
    await service.getNodeContext({ workspacePath, currentSessionId: parentId, nodeRef: '1' });
    expect(await store.load()).toEqual(snapshot);
    const current = { ...historical, session_id: 'new-parent' };
    expect(JSON.stringify(await processCodexHook(current))).toContain('唯一结论');
    expect(await processCodexHook(current)).toEqual({});
    expect((await store.load())!.nodes[rootNode.id]!.childIds).toHaveLength(1);
  });

  it('ignores unrelated prompts, nested repositories and attempts to redirect an existing thread', async () => {
    const input = { cwd: workspacePath, session_id: parentId, hook_event_name: 'UserPromptSubmit' };
    expect(await processCodexHook(input)).toEqual({});
    expect(store.exists()).toBe(false);
    await service.createRoot({ workspacePath, ...root });
    const branch = await service.branchSubquestion({ workspacePath, ...child, spawnSession: false });
    const prompt = (branch.data.navigation as NavigationGuide).startPrompt!;
    const before = await readFile(store.jsonPath, 'utf8');
    await expect(service.branchSubquestion({ workspacePath, ...child, existingChildSessionId: parentId }))
      .rejects.toThrow(/已绑定/);
    const cwd = join(workspacePath, 'another-project');
    await mkdir(join(cwd, '.git'), { recursive: true });
    for (const params of [
      { prompt }, { prompt, cwd, session_id: childId },
      { prompt: `example: ${prompt}`, session_id: childId },
      { prompt, session_id: childId, hook_event_name: 'Stop' },
      { prompt: '$session-tree:tree resume n_deadbeef', session_id: childId },
    ]) expect(await processCodexHook({ ...input, ...params })).toEqual({});
    expect(await readFile(store.jsonPath, 'utf8')).toBe(before);
  });

  it('keeps changes made before a link opens and makes repeated binding idempotent', async () => {
    await service.createRoot({ workspacePath, ...root });
    const branch = await service.branchSubquestion({ workspacePath, ...child, spawnSession: false });
    await service.updateNodeDetails({ workspacePath, nodeRef: '1.1', appendNotes: ['新增笔记'] });
    const result = await processCodexHook({
      cwd: workspacePath, hook_event_name: 'UserPromptSubmit', session_id: childId,
      prompt: (branch.data.navigation as NavigationGuide).startPrompt,
    });
    expect(JSON.stringify(result)).toContain('新增笔记');
    const before = await store.load();
    await service.bindSession({ workspacePath, sessionId: childId, nodeRef: '1.1' });
    expect(await store.load()).toEqual(before);
  });
});
