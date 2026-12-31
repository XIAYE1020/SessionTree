import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTreeStore, bindSessionToNode } from '@session-tree/core';
import {
  AntigravityAdapter, acknowledgePanelSwitch, loadWorkspaceRegistry, recordWorkspaceContext,
  requestPanelSwitch, resolveActiveWorkspace, takePanelSwitch,
} from '@session-tree/adapter-antigravity';
import { CodexDesktopAdapter } from '@session-tree/adapter-codex/desktop';
import { createWebServer } from '../src/web/server.js';
import {
  readWebRuntimeRecord,
  removeWebRuntimeRecord,
  resolveBundledAppDir,
  writeWebRuntimeRecord,
} from '../src/web/app-data.js';
import {
  buildWebFocusUrl,
  ensureAndOpenWebApp,
  openExternalWebUrl,
} from '../src/web/web-launcher.js';
import release from '../../../package.json' with { type: 'json' };

describe('SessionTree web', () => {
  let dir: string;
  let server: Awaited<ReturnType<typeof createWebServer>>;
  let url: string;
  let project: string;
  let parent: { treeId: string; nodeId: string };
  let codex: CodexDesktopAdapter;
  const activity = vi.fn((info: { workspacePath: string; conversationId?: string }) =>
    recordWorkspaceContext({ ...info, pluginDataDir: join(dir, 'plugin') }));
  const navigate = vi.fn(async () => ({ status: 'accepted' as const, message: 'ok' }));
  const create = vi.fn(async (body: any) =>
    Response.json({ conversation: { id: 'agy-selected', metadata: { projectId: body.projectId } } }));
  const fork = vi.fn(async (_body: unknown) => Response.json({ newCascadeId: 'agy-fork' }));
  const updateConv = vi.fn(async (_body: any) => Response.json({ conversation: { id: 'agy-selected' } }));
  const headers = { 'Content-Type': 'application/json', 'X-Session-Tree': 'web' };
  async function post(route: string, args = {}) {
    const result = await fetch(url + route, {
      method: 'POST', body: JSON.stringify({ project, ...args }), headers,
    });
    const body = await result.json();
    if (!result.ok) throw new Error(body.error);
    return body;
  }
  const input = (host = 'antigravity') => ({
    ...parent, agent: host, question: '分叉的新问题', requestId: randomUUID(),
  });
  async function bindParent(agentType: 'codex' | 'antigravity', sessionId: string) {
    await new SessionTreeStore(dir).transact(doc => {
      const bound = bindSessionToNode(doc!, { nodeId: parent.nodeId, binding: { agentType, sessionId } });
      return { doc: bound.doc, result: undefined };
    });
  }
  async function codexRequests() {
    return (await readFile(join(dir, 'requests.jsonl'), 'utf8')).trim()
      .split('\n').map(line => JSON.parse(line)).filter(req => /^(turn|thread)\//.test(req.method));
  }
  beforeEach(async () => {
    navigate.mockClear();
    create.mockClear();
    fork.mockClear();
    updateConv.mockClear();
    activity.mockClear();
    dir = await realpath(await mkdtemp(join(tmpdir(), 'st-web-')));
    const agy = new AntigravityAdapter({
      lsAddress: 'localhost:3333', csrfToken: 'test', fetchImpl: async (input, init) => {
        if (String(input).endsWith('/CreateConversation')) return create(JSON.parse(String(init?.body)));
        if (String(input).endsWith('/ForkConversation')) return fork(JSON.parse(String(init?.body)));
        if (String(input).endsWith('/UpdateConversation')) return updateConv(JSON.parse(String(init?.body)));
        if (String(input).endsWith('/GetCascadeTrajectory')) return Response.json({ trajectory: { steps: [
          { userInput: { userResponse: '当前用户问题' } },
          { toolCall: { result: '无关材料' } },
          { plannerResponse: { response: '当前进展 ' + JSON.parse(String(init?.body)).cascadeId } },
        ] } });
        return Response.json({ id: 'agy-selected' });
      },
    });
    // A real subprocess talking the Codex protocol, with no account, network or user sessions.
    codex = new CodexDesktopAdapter(dir, () => spawn(process.execPath, ['-e', `
      const lines = require('node:readline').createInterface({ input: process.stdin });
      let threadId = 'codex-new';
      lines.on('line', line => {
        const {id, method, params} = JSON.parse(line);
        if (!id) return;
        require('node:fs').appendFileSync(require('node:path').join(process.argv[1], 'requests.jsonl'), line+'\\n');
        let result = {};
        if (method === 'thread/turns/list') {
          result = { data: [{ items: [
            { type: 'userMessage', content: [{ type: 'text', text: '当前用户问题' }] },
            { type: 'commandExecution', text: '无关材料' },
            { type: 'agentMessage', phase: 'commentary', text: '无关材料' },
            { type: 'agentMessage', text: '当前进展 ' + params.threadId },
          ] }] };
        }
        if (method === 'thread/start') {
          if (params.cwd !== process.argv[1] || params.ephemeral !== false) process.exit(2);
          result = { thread: { id: 'codex-new' } };
        }
        if (method === 'thread/fork') {
          if (params.threadId === 'unsupported') {
            console.log(JSON.stringify({ id, error: { message: 'Fork unsupported' } }));
            return;
          }
          threadId = params.threadId === 'same-id' ? params.threadId : 'codex-fork';
          result = { thread: { id: threadId, sessionId: 'root-thread', forkedFromId: params.threadId } };
        }
        if (method === 'turn/start') {
          const text = params.input[0].text;
          require('node:fs').writeFileSync(require('node:path').join(process.argv[1], 'prompt.txt'), text);
          result = { turn: { id: 'first' } };
        }
        console.log(JSON.stringify({ id, result }));
        if (method === 'thread/name/set') {
          console.log(JSON.stringify({ method:'turn/completed', params:{threadId:'other',turn:{status:'completed'}} }));
          setTimeout(() => {
            require('node:fs').writeFileSync(require('node:path').join(process.argv[1], 'done'), 'ok');
            console.log(JSON.stringify({ method:'turn/completed', params:{threadId,turn:{status:'completed'}} }));
          }, 160);
        }
      });
    `, dir], { windowsHide: true }));
    server = await createWebServer({
      workspaces: [dir], assets: dir,
      adapter: host => host === 'codex' ? codex : agy, navigate, onAntigravityActivity: activity,
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr !== 'object') throw new Error('no address');
    url = `http://127.0.0.1:${addr.port}/api/`;
    project = (await post('projects')).projects[0].id;
    const { nodeId } = await post('root', { title: '选中的主线', question: '父问题材料' });
    await post('root', { title: '另一条主线', question: '无关材料' });
    parent = { nodeId, treeId: (await post('tree')).tree.treeId };
    activity.mockClear();
  });
  afterEach(async () => {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });

  it('serves both stylesheets and the shared icon sprite with the browser MIME types', async () => {
    for (const [file, contentType] of [
      ['shared.css', 'text/css'], ['styles.css', 'text/css'], ['icons.svg', 'image/svg+xml'],
    ] as const) {
      const source = await readFile(new URL('../../ui/web/' + file, import.meta.url), 'utf8');
      await writeFile(join(dir, file), source);
      const response = await fetch(new URL('/' + file, url));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain(contentType);
      expect(await response.text()).toBe(source);
    }
  });

  it('creates only one new conversation on concurrent POSTs and navigates using the saved binding', async () => {
    const data = input();
    const [a, b] = await Promise.all([post('branch', data), post('branch', data)]);
    expect(a).toEqual(b);
    expect(create).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('antigravity', 'agy-selected');
    expect(activity).toHaveBeenCalledWith(expect.objectContaining({
      workspacePath: dir, conversationId: 'agy-selected',
    }));
    const prompt = create.mock.calls[0]![0].prompt[0].text;
    expect(prompt).toContain('父问题材料');
    expect(prompt).not.toContain('无关材料');
    expect(prompt).not.toContain('/back');
    const saved = (await new SessionTreeStore(dir).load())!;
    expect(saved.nodes[a.nodeId]).toMatchObject({
      parentId: parent.nodeId, displayCode: '1.1', sessions: [{ agentType: 'antigravity', sessionId: 'agy-selected' }],
    });
    await expect(post('branch', { ...data, question: '篡改' })).rejects.toThrow(/改变/);
  });

  it('sends the selected question and context to Codex without invoking the back skill', async () => {
    const result = await post('branch', input('codex'));
    const first = (await readFile(join(dir, 'requests.jsonl'), 'utf8')).split('\n')[0]!;
    expect(JSON.parse(first)).toMatchObject({
      method: 'initialize', params: { clientInfo: { name: 'session_tree', version: release.version } },
    });
    const prompt = await readFile(join(dir, 'prompt.txt'), 'utf8');
    expect(prompt).toContain('父问题材料');
    expect(prompt).toContain('子问题：分叉的新问题');
    expect(prompt).not.toContain('无关材料');
    expect(prompt).not.toContain('$session-tree:back');
    expect(prompt).not.toContain('/back');
    const saved = (await new SessionTreeStore(dir).load())!;
    expect(saved.nodes[result.nodeId]).toMatchObject({
      parentId: parent.nodeId, status: 'active', conclusionSummary: '',
    });
  });

  it('forks the latest active Codex binding, then switches agents using the recorded context', async () => {
    expect((await post('tree')).nativeForkAgents).toEqual(['codex', 'antigravity']);
    await bindParent('codex', 'older');
    await bindParent('antigravity', 'other-host');
    await bindParent('codex', 'chosen');
    const question = '先算第一步。\n再比较两组结果。';
    const data = { ...input('codex'), question, currentSessionId: 'unrelated' };
    const [a, b] = await Promise.all([post('branch', data), post('branch', data)]);
    expect(a).toEqual(b);
    expect(a.sessionId).toBe('codex-fork');
    expect(navigate).toHaveBeenCalledExactlyOnceWith('codex', 'codex-fork');
    const requests = await codexRequests();
    expect(requests.map(r => r.method)).toEqual(['thread/fork', 'turn/start', 'thread/name/set']);
    expect(requests[0].params).toEqual({ threadId: 'chosen', cwd: dir, ephemeral: false, excludeTurns: true });
    expect(requests[1].params).toEqual({
      threadId: 'codex-fork', input: [{ type: 'text', text: question, text_elements: [] }],
    });
    expect(requests[2].params).toMatchObject({ threadId: 'codex-fork', name: expect.stringContaining('[1.1]') });
    const saved = (await post('tree')).tree;
    expect(saved.nodes[parent.nodeId].childIds).toEqual([a.nodeId]);
    expect(saved.nodes[a.nodeId]).toMatchObject({
      contextSummary: '', sessions: [{ agentType: 'codex', sessionId: 'codex-fork' }],
    });
    expect((await post('replay', { ...parent, nodeId: a.nodeId })).text).toContain('父问题材料');

    await post('branch', { ...input(), nodeId: a.nodeId });
    expect(fork).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    const prompt = create.mock.calls[0]![0].prompt[0].text;
    expect(prompt).toContain('当前进展 codex-fork');
    expect(prompt).toContain(question);
    expect(prompt).not.toContain('无关材料');
  });

  it('ignores an older matching host and compresses only the actual current Antigravity chat', async () => {
    await bindParent('codex', 'old-codex');
    await bindParent('antigravity', 'agy-live');
    const before = (await post('tree')).tree.nodes[parent.nodeId].sessions;
    const result = await post('branch', input('codex'));
    const requests = await codexRequests();
    expect(requests.map(r => r.method)).toEqual(['thread/start', 'turn/start', 'thread/name/set']);
    const prompt = requests[1].params.input[0].text;
    expect(prompt).toContain('当前进展 agy-live');
    expect(prompt).not.toMatch(/old-codex|无关材料|科研子问题讨论/);
    const tree = (await post('tree')).tree;
    expect(tree.nodes[parent.nodeId].sessions).toEqual(before);
    expect(tree.nodes[result.nodeId].sessions[0].agentType).toBe('codex');
  });

  it('switches the same node to a fresh chat, opens history read-only and restores explicitly', async () => {
    await bindParent('antigravity', 'older-agy');
    await bindParent('codex', 'current-codex');
    const request = input();
    const [a, b] = await Promise.all([post('switch', request), post('switch', request)]);
    expect(a).toEqual(b);
    expect(a.nodeId).toBe(parent.nodeId);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0].prompt[0].text).toContain('当前进展 current-codex');
    expect((await codexRequests()).map(r => r.method)).toEqual(['thread/turns/list']);
    const after = (await post('tree')).tree;
    expect(after.nodes[parent.nodeId]).toMatchObject({ childIds: [], sessions: [
      { sessionId: 'older-agy', status: 'historical' },
      { sessionId: 'current-codex', status: 'historical' },
      { sessionId: 'agy-selected', status: 'active' },
    ] });
    const historic = { ...parent, agent: 'codex', historySessionId: 'current-codex' };
    await expect(post('open', { ...historic, historySessionId: 'wrong' })).rejects.toThrow();
    await post('open', historic);
    expect(navigate).toHaveBeenLastCalledWith('codex', 'current-codex');
    expect((await post('tree')).tree).toEqual(after);
    await post('restore', historic);
    expect((await post('tree')).tree.nodes[parent.nodeId].sessions.map((s: any) => s.status))
      .toEqual(['historical', 'active', 'historical']);
    await post('branch', input('codex'));
    expect((await codexRequests()).find(r => r.method === 'thread/fork').params.threadId).toBe('current-codex');
  });

  it('does not replace the current session or fall back to history if summary or launch fails', async () => {
    await bindParent('antigravity', 'old');
    await bindParent('codex', 'live');
    const before = (await post('tree')).tree;
    vi.spyOn(codex, 'summarizeSession').mockRejectedValue(new Error('offline'));
    await expect(post('branch', input())).rejects.toThrow('仅用节点资料');
    expect(fork).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    create.mockRejectedValueOnce(new Error('not available'));
    await expect(post('switch', { ...input(), nodeOnly: true })).rejects.toThrow('not available');
    expect((await post('tree')).tree).toEqual(before);
    await post('branch', { ...input(), nodeOnly: true });
    expect(create.mock.calls.at(-1)![0].prompt[0].text).toContain('父问题材料');
    expect(fork).not.toHaveBeenCalled();
  });

  it('does not commit a fork under a parent that switched while the host was launching', async () => {
    await bindParent('antigravity', 'former');
    await expect(post('branch', { ...input(), expectedSource: 'codex:old' })).rejects.toThrow('已变更');
    expect(fork).not.toHaveBeenCalled();
    fork.mockImplementationOnce(async () => {
      await bindParent('codex', 'newer');
      return Response.json({ newCascadeId: 'fork-in-flight' });
    });
    await expect(post('branch', input())).rejects.toThrow('fork-in-flight');
    expect((await post('tree')).tree.nodes[parent.nodeId]).toMatchObject({
      childIds: [], sessions: [{ status: 'historical' }, { sessionId: 'newer', status: 'active' }],
    });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('requires a native fork implementation when a new adapter can only create fresh chats', async () => {
    await bindParent('codex', 'chosen');
    const before = (await post('tree')).tree;
    vi.spyOn(codex, 'getCapabilities').mockReturnValue({ ...codex.getCapabilities(), canForkSession: false });
    expect((await post('tree')).nativeForkAgents).toEqual(['antigravity']);
    await expect(post('branch', input('codex'))).rejects.toThrow(/暂不支持原生 Fork/);
    expect(existsSync(join(dir, 'requests.jsonl'))).toBe(false);
    expect((await post('tree')).tree).toEqual(before);
  });

  it('can fork without adding a turn when automatic sending is off', async () => {
    const result = await codex.forkSession({ parentSessionId: 'chosen', groupId: 'g', title: 'Child', tags: [] });
    expect(result.session?.sessionId).toBe('codex-fork');
    expect(await codex.waitForHandoff('codex-fork')).toBe('completed');
    expect((await codexRequests()).map(r => r.method)).toEqual(['thread/fork', 'thread/name/set']);
  });

  it('uses Antigravity Fork from the web and never submits the question a second time', async () => {
    await bindParent('antigravity', 'agy-parent');
    const result = await post('branch', input());
    expect(fork).toHaveBeenCalledExactlyOnceWith({
      sourceCascadeId: 'agy-parent', forkAtStepIndex: -1,
      targetForkWorkspace: 'FORK_TARGET_CURRENT_WORKSPACE', items: [{ text: '分叉的新问题' }],
    });
    expect(create).not.toHaveBeenCalled();
    expect(result.sessionId).toBe('agy-fork');
    expect(navigate).toHaveBeenCalledExactlyOnceWith('antigravity', 'agy-fork');
  });

  it.each(['same-id', 'unsupported'])('does not start a fresh thread or send to a parent after a bad Codex fork (%s)', async id => {
    await bindParent('codex', id);
    const before = (await post('tree')).tree;
    await expect(post('branch', input('codex'))).rejects.toThrow(/Fork/);
    expect((await codexRequests()).map(r => r.method)).toEqual(['thread/fork']);
    expect((await post('tree')).tree).toEqual(before);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does not open a new Codex URI before its short first turn is complete', async () => {
    const ready: boolean[] = [];
    navigate.mockImplementationOnce(async () => {
      ready.push(existsSync(join(dir, 'done')));
      return { status: 'accepted', message: 'ok' };
    });
    const result = await post('branch', input('codex'));
    expect(result.navigation.status).toBe('accepted');
    expect(ready).toEqual([true]);
    expect(activity).not.toHaveBeenCalled();
  });

  it('bounds the wait for a long first turn without stopping the model or creating another thread', async () => {
    await codex.createChildSession({ title: '测试', tags: [], groupId: 'g',
      initialPrompt: '分叉的新问题' });
    expect(await codex.waitForHandoff('codex-new', 5)).toBe('running');
    await vi.waitFor(() => expect(existsSync(join(dir, 'done'))).toBe(true));
  });

  it('keeps separate workspace trees when switching projects and rejects relative paths', async () => {
    const second = join(dir, 'second');
    await mkdir(second);
    await expect(post('add-project', { path: '../second' })).rejects.toThrow(/绝对路径/);
    expect(activity).not.toHaveBeenCalled();
    const { id } = await post('add-project', { path: second });
    expect(activity).toHaveBeenCalledWith({ workspacePath: second });
    expect((await post('add-project', { path: second })).id).toBe(id);
    const pluginDataDir = join(dir, 'plugin');
    const registry = loadWorkspaceRegistry(pluginDataDir);
    expect(registry.workspaces.map(w => w.workspacePath)).toEqual([second, dir]);
    expect(registry.conversationToWorkspace).toEqual({});
    expect((await resolveActiveWorkspace({ pluginDataDir })).knownWorkspaces).toContain(second);
    expect((await post('tree', { project: id })).tree).toBeNull();
    await post('root', { project: id, title: '第二个项目', question: '另一个问题' });
    await expect(post('branch', { ...input(), project: id })).rejects.toThrow(/更换/);
    expect((await post('tree')).tree.rootIds).toHaveLength(2);
    expect(create).not.toHaveBeenCalled();
  });

  it('records the stored Antigravity binding before reopening a previously added project', async () => {
    const child = await post('branch', input());
    const pluginDataDir = join(dir, 'plugin');
    const scratch = join(dir, 'scratch');
    await mkdir(scratch);
    await recordWorkspaceContext({ pluginDataDir, workspacePath: scratch, conversationId: 'agy-selected' });
    navigate.mockImplementationOnce(async () => {
      expect(loadWorkspaceRegistry(pluginDataDir).conversationToWorkspace['agy-selected']).toBe(dir);
      return { status: 'accepted', message: 'ok' };
    });
    const { navigation } = await post('open', {
      ...parent, nodeId: child.nodeId, agent: 'antigravity', sessionId: 'untrusted',
    });
    expect(navigation.status).toBe('accepted');
    expect(loadWorkspaceRegistry(pluginDataDir).conversationToWorkspace).toEqual({ 'agy-selected': dir });
  });

  it('runs a Codex turn with the selected context and reopens it after a failed desktop launch', async () => {
    const agy = await post('branch', input());
    navigate.mockRejectedValueOnce(new Error('no protocol handler'));
    const result = await post('branch', { ...input('codex'), nodeId: agy.nodeId });
    expect(result.navigation.status).toBe('failed');
    const prompt = await readFile(join(dir, 'prompt.txt'), 'utf8');
    expect(prompt).toContain('父问题材料');
    expect(prompt).toContain('父问题：分叉的新问题');
    const node = (await post('tree')).tree.nodes[result.nodeId];
    expect(node.displayCode).toBe('1.1.1');
    expect(node.sessions).toMatchObject([{ agentType: 'codex', sessionId: 'codex-new' }]);
    await post('open', { ...parent, nodeId: result.nodeId, agent: 'codex', sessionId: 'untrusted' });
    expect(navigate).toHaveBeenLastCalledWith('codex', 'codex-new');
    expect(Object.keys((await post('tree')).tree.nodes)).toHaveLength(4);
  });

  it('refuses invalid parent IDs, foreign origins and unregistered projects before launching', async () => {
    const body = JSON.stringify({ project, ...input() });
    for (const h of [{ ...headers, Origin: 'https://example.org' }, { 'Content-Type': 'application/json' }]) {
      expect((await fetch(url + 'branch', { headers: h, method: 'POST', body })).status).toBe(403);
    }
    for (const patch of [{ treeId: 'st_aaaaaaaa' }, { nodeId: 'n_12345678' },
      { project: randomUUID() }, { agent: 'manual' }, { question: ' ' }]) {
      await expect(post('branch', { ...input(), ...patch })).rejects.toThrow();
    }
    expect(create).not.toHaveBeenCalled();
  });

  it('retains the tree on conversation failure and rejects stale edits and deletions', async () => {
    const before = (await post('tree')).tree;
    create.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    await expect(post('branch', input())).rejects.toThrow();
    expect((await post('tree')).tree).toEqual(before);
    const update = { ...parent, title: '修改', question: '新', status: 'parked',
      conclusion: '稍后讨论', updatedAt: before.nodes[parent.nodeId].updatedAt };
    await post('edit', update);
    await expect(post('edit', update)).rejects.toThrow(/更新/);
    await expect(post('delete', { ...parent, revision: before.revision })).rejects.toThrow(/更新/);
    expect((await post('replay', parent)).text).toContain('稍后讨论');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('passes a switch to just one sidecar and waits for its acknowledgement', async () => {
    const result = requestPanelSwitch('agy-chat-1', dir, 2000);
    let job = null;
    for (let i = 0; i < 40 && !job; i++) {
      await delay(10);
      job = await takePanelSwitch(dir);
    }
    expect(job?.sessionId).toBe('agy-chat-1');
    expect(await takePanelSwitch(dir)).toBeNull();
    await acknowledgePanelSwitch(job!.key, true, dir);
    expect(await result).toBe('accepted');
    await expect(requestPanelSwitch('../other', dir)).rejects.toThrow();
  });

  it('pre-extracts 0-token conclusion drafts from active Antigravity/Codex sessions and syncs Antigravity title prefixes on edit', async () => {
    // 1. Unbound node returns empty draft smoothly without error
    expect(await post('summarize', parent)).toEqual({
      summary: '',
      agent: null,
      hasSession: false,
    });
    // Missing X-Session-Tree header is rejected with 403
    const forbidden = await fetch(url + 'summarize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, ...parent }),
    });
    expect(forbidden.status).toBe(403);

    // 2. Antigravity-bound node extracts original compressDiscussion draft & syncs ✅ / ⏸️ title prefix on edit
    await bindParent('antigravity', 'agy-live-1');
    const agySummary = await post('summarize', parent);
    expect(agySummary).toEqual({
      summary: '需求：当前用户问题\n进展：当前进展 agy-live-1',
      agent: 'antigravity',
      hasSession: true,
    });

    const doc1 = (await post('tree')).tree;
    updateConv.mockClear();
    await post('edit', {
      ...parent,
      title: '选中的主线',
      question: '父问题材料',
      status: 'resolved',
      conclusion: agySummary.summary,
      updatedAt: doc1.nodes[parent.nodeId].updatedAt,
    });
    expect(updateConv).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'agy-live-1',
      annotations: { title: '✅ [1] 选中的主线' },
    });

    const doc2 = (await post('tree')).tree;
    updateConv.mockClear();
    await post('edit', {
      ...parent,
      title: '选中的主线',
      question: '父问题材料',
      status: 'parked',
      conclusion: '暂缓推进',
      updatedAt: doc2.nodes[parent.nodeId].updatedAt,
    });
    expect(updateConv).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'agy-live-1',
      annotations: { title: '⏸️ [1] 选中的主线' },
    });

    // 3. Codex-bound node extracts 0-token draft from Codex thread turns
    await bindParent('codex', 'codex-live-1');
    const codexSummary = await post('summarize', parent);
    expect(codexSummary).toEqual({
      summary: '需求：当前用户问题\n进展：当前进展 codex-live-1',
      agent: 'codex',
      hasSession: true,
    });
  });

  it('discovers or auto-launches the local web service via web-runtime.json and builds a workspace+node deep link', async () => {
    const appDataDir = join(dir, 'appdata');
    const addr = server.address();
    if (!addr || typeof addr !== 'object') throw new Error('no address');
    const livePort = addr.port;

    // 1. web-runtime.json respects expectedPid on cleanup so an old exit cannot delete a newer instance
    await writeWebRuntimeRecord(appDataDir, {
      port: livePort,
      pid: 22222,
      startedAt: '2026-12-30T10:00:00.000Z',
    });
    await removeWebRuntimeRecord(appDataDir, 11111);
    expect((await readWebRuntimeRecord(appDataDir))?.port).toBe(livePort);

    // 2. When web-runtime.json points to the running server, reuses it without spawning and registers workspace
    const extraWorkspace = join(dir, 'extra-ws');
    await mkdir(extraWorkspace);
    const openedUrls: string[] = [];
    const spawnBg = vi.fn();
    const res1 = await ensureAndOpenWebApp({
      appDataDir,
      workspacePath: extraWorkspace,
      treeId: parent.treeId,
      nodeId: parent.nodeId,
      probeDefaultPort: false,
      spawnBackground: spawnBg,
      openBrowser: async (targetUrl) => {
        openedUrls.push(targetUrl);
      },
    });
    expect(res1.launched).toBe(false);
    expect(res1.port).toBe(livePort);
    expect(spawnBg).not.toHaveBeenCalled();
    expect(openedUrls).toEqual([
      buildWebFocusUrl(livePort, {
        workspacePath: extraWorkspace,
        treeId: parent.treeId,
        nodeId: parent.nodeId,
      }),
    ]);
    expect((await post('projects')).projects.some((p: any) => p.path === extraWorkspace)).toBe(true);

    // 3. When web-runtime.json is stale/missing on Windows with bundled tray, spawns SessionTree.exe --background
    await removeWebRuntimeRecord(appDataDir, 22222);
    const bundledApp = resolveBundledAppDir(appDataDir);
    await mkdir(bundledApp, { recursive: true });
    await writeFile(join(bundledApp, 'SessionTree.exe'), 'stub');
    await writeFile(join(bundledApp, 'server.mjs'), '// stub');

    const res2 = await ensureAndOpenWebApp({
      appDataDir,
      platform: 'win32',
      workspacePath: dir,
      treeId: parent.treeId,
      nodeId: parent.nodeId,
      probeDefaultPort: false,
      pollIntervalMs: 25,
      startupTimeoutMs: 2000,
      spawnBackground: async (req) => {
        spawnBg(req);
        await writeWebRuntimeRecord(appDataDir, {
          port: livePort,
          pid: 33333,
          startedAt: new Date().toISOString(),
        });
      },
      openBrowser: async (targetUrl) => {
        openedUrls.push(targetUrl);
      },
    });
    expect(res2.launched).toBe(true);
    expect(spawnBg).toHaveBeenCalledExactlyOnceWith({
      file: join(bundledApp, 'SessionTree.exe'),
      args: ['--background'],
      cwd: bundledApp,
      kind: 'tray',
    });

    // 4. Non-Windows / no tray falls back to Node runtime + server.mjs --daemon, and openExternalWebUrl blocks non-loopback URLs
    await removeWebRuntimeRecord(appDataDir, 33333);
    spawnBg.mockClear();
    const res3 = await ensureAndOpenWebApp({
      appDataDir,
      platform: 'darwin',
      probeDefaultPort: false,
      pollIntervalMs: 25,
      startupTimeoutMs: 2000,
      resolveRuntime: async () => ({
        available: true,
        executablePath: process.execPath,
        source: 'system',
        version: '22.14.0',
        major: 22,
        systemNode: { found: true, path: process.execPath, version: '22.14.0', major: 22, supported: true },
        bundledNode: { supportedPlatform: false, expectedPath: null, exists: false, version: null, major: null, supported: false },
        detail: 'ok',
      }),
      spawnBackground: async (req) => {
        spawnBg(req);
        await writeWebRuntimeRecord(appDataDir, {
          port: livePort,
          pid: 44444,
          startedAt: new Date().toISOString(),
        });
      },
      openBrowser: async () => {},
    });
    expect(res3.launched).toBe(true);
    expect(spawnBg).toHaveBeenCalledExactlyOnceWith({
      file: process.execPath,
      args: [join(bundledApp, 'server.mjs'), '--daemon'],
      cwd: bundledApp,
      kind: 'node',
    });

    await expect(
      openExternalWebUrl('https://evil.example.com/', { execFileImpl: vi.fn() }),
    ).rejects.toThrow(/127\.0\.0\.1/);
  });
});
