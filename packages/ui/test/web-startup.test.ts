import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const script = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
const projects = ['A', 'B'].map(id => ({ id, name: id, path: '/' + id }));

function snapshot(project: string) {
  const rootIds = ['first', 'second'];
  const nodes = Object.fromEntries(rootIds.map(id => [id, {
    id, title: id, question: id, status: 'active', childIds: [], notes: [], references: [],
    sessions: [] as { agentType: string; status: string; sessionId: string }[],
  }]));
  return { tree: { treeId: project, rootIds, nodes }, lastNode: 'second' };
}

function delayedRead() {
  let resolve!: (value: ReturnType<typeof snapshot>) => void;
  const promise = new Promise<ReturnType<typeof snapshot>>(done => { resolve = done; });
  return { promise, resolve };
}

// Run the shipped script with controllable HTTP responses and a manual poll
// clock. No real browser profile, workspace registry or Agent is involved.
async function launch(read = async (id: string) => snapshot(id), search = '') {
  const elements = new Map<string, any>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      value: '', style: {}, classList: { toggle() {} }, setAttribute() {}, querySelector() { return null; },
      click() { this.onclick(); }, focus() {}, scrollIntoView() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return elements.get(id);
  };
  let click!: (event: unknown) => Promise<void>;
  let poll!: () => void;
  let clock = 10;
  const branch = vi.fn<() => Promise<string>>();
  const open = vi.fn();
  const list = vi.fn(() => projects);
  const remember = vi.fn();
  const add = vi.fn();
  const replaceState = vi.fn();
  element('form').reportValidity = () => true;
  const document = {
    getElementById: element, querySelectorAll: () => [],
    onkeydown(_event: unknown) {},
    addEventListener(type: string, listener: typeof click) { if (type === 'click') click = listener; },
  };
  runInNewContext(script, {
    location: { pathname: '/', search }, history: { replaceState }, URLSearchParams,
    FormData: class { *[Symbol.iterator]() { yield ['path', element('manual-path').value]; } },
    document, performance: { timeOrigin: 1000, now: () => clock }, crypto, AbortController, setTimeout() {}, clearTimeout() {},
    setInterval(fn: typeof poll) { poll = fn; },
    localStorage: {
      getItem() { throw new Error('Storage disabled'); },
      setItem() { throw new Error('Storage disabled'); },
    },
    async fetch(route: string, options: { body: string }) {
      const body = JSON.parse(options.body);
      if (route === '/api/projects') return Response.json({ projects: list(), lastProject: 'A', remember: true });
      if (route === '/api/demo') return Response.json(snapshot('demo'));
      if (route === '/api/add-project') {
        add(body);
        return Response.json({ id: 'C', projects: [...projects, { id: 'C', name: 'C', path: body.path }] });
      }
      if (route === '/api/agents/doctor') return Response.json({
        overallStatus: 'ready',
        runtime: { available: true, source: 'system', version: '22.14.0', detail: 'ok' },
        agents: {
          antigravity: { status: 'ready', actionLabel: null, summary: '就绪', clientDetected: true, clientDir: '/agy', installed: true, installedVersion: '1.0.0', bundledVersion: '1.0.0', upToDate: true, filesComplete: true, nodeBinding: { valid: true, detail: 'ok' }, connection: { connected: false, detail: 'offline' } },
          codex: { status: 'ready', actionLabel: null, summary: '就绪', cli: { found: true, detail: 'ok' }, auth: { state: 'logged_in', detail: 'ok' }, marketplace: { state: 'managed', detail: 'ok' }, plugin: { installed: true, enabled: true, installedVersion: '1.0.0', upToDate: true }, nodeBinding: { valid: true, detail: 'ok' } },
        },
      });
      if (route === '/api/tree') return Response.json(await read(body.project));
      if (route === '/api/remember') { remember(body); return Response.json({}); }
      if (route === '/api/open') { open(body); return Response.json({ navigation: { status: 'accepted' } }); }
      if (route === '/api/branch') return Response.json({ nodeId: await branch(), navigation: { status: 'accepted' } });
      throw new Error('Unexpected request: ' + route);
    },
  });
  await setImmediate();
  return {
    element, remember, poll, branch, open, list, add, replaceState, advance: () => { clock += 1000; },
    escape: (isComposing = false) => document.onkeydown({ key: 'Escape', target: element('draft'), isComposing, preventDefault() {} }),
    press: (dataset: object) => click({ target: { closest: () => ({ dataset, classList: { contains: () => false } }) } }),
  };
}

it('offers a jump only for the current agent in both views and opens it without creating a chat', async () => {
  const { element, press, open, branch } = await launch(async project => {
    const data = snapshot(project);
    const past = { agentType: 'antigravity', status: 'historical', sessionId: 'old' };
    data.tree.nodes.first!.sessions.push(past, { agentType: 'codex', status: 'active', sessionId: 'current' });
    data.tree.nodes.second!.sessions.push({ ...past, sessionId: 'older' });
    return data;
  });
  for (const view of ['map', 'list']) {
    element(view).click();
    expect(element('tree').innerHTML.match(/class="agent-mark"/g)).toHaveLength(1);
    expect(element('tree').innerHTML).toContain('aria-label="Codex"');
    expect(element('tree').innerHTML).not.toContain('aria-label="Antigravity"');
    expect(element('tree').innerHTML).toContain('data-jump="first"');
    expect(element('tree').innerHTML).toContain('title="在 Codex 中打开当前对话"');
    expect(element('tree').innerHTML).toContain('打开</button>');
    expect(element('tree').innerHTML).not.toContain('data-jump="second"');
    expect(element('tree').innerHTML).toContain('data-fork="second"');
  }
  await press({ fork: 'second' });
  await press({ jump: 'first' });
  expect(open).toHaveBeenCalledExactlyOnceWith({ project: 'A', treeId: 'A', nodeId: 'first', agent: 'codex' });
  expect(branch).not.toHaveBeenCalled();
  expect(element('compose').hidden).toBe(true);
});

it('offers handoff only for an active conversation and explains what happens to its history', async () => {
  const { element, press } = await launch(async project => {
    const data = snapshot(project);
    data.tree.nodes.first!.sessions.push({ agentType: 'codex', status: 'active', sessionId: 'current' });
    data.tree.nodes.second!.sessions.push({ agentType: 'antigravity', status: 'historical', sessionId: 'old' });
    return data;
  });
  const detail = () => element('detail').innerHTML;
  expect(detail()).toContain('设为当前对话');
  expect(detail()).toContain('用 Codex 新建对话');
  expect(detail()).not.toContain('接手');
  await press({ switch: 'codex' });
  expect(element('heading').textContent).toBe('新建 Codex 对话');
  expect(element('confirm').textContent).toBe('新建并打开');
  expect(element('fields').innerHTML).not.toContain('对话摘要');
  element('cancel').click();

  await press({ select: 'first' });
  expect(detail()).toContain('当前对话 · Codex');
  expect(detail()).toContain('打开当前对话');
  expect(detail()).toContain('用 Antigravity 接手');
  expect(detail()).not.toContain('用 Codex 接手');
  await press({ switch: 'antigravity' });
  expect(element('heading').textContent).toBe('用 Antigravity 接手当前问题？');
  expect(element('fields').innerHTML).toContain('在 Antigravity 中新建对话');
  expect(element('fields').innerHTML).toContain('原对话会保留在历史中');
  expect(element('fields').innerHTML).toContain('仅用节点资料，不带入对话摘要');
  expect(element('confirm').textContent).toBe('确认接手');
});

it('only shows the composer on explicit fork and retains a hidden draft without allowing submission', async () => {
  const { element, press, branch, poll, escape } = await launch();
  expect(element('compose').hidden).toBe(true);
  expect(element('detail').innerHTML).toContain('用 Antigravity 新建对话');
  expect(element('detail').innerHTML).not.toContain('接手');
  await press({ select: 'first' });
  expect(element('compose').hidden).toBe(true);
  await press({ fork: 'first' });
  expect(element('compose').hidden).toBe(false);
  expect(element('launch-title').textContent).toBe('创建并打开');
  element('draft').value = '稍后再问';
  element('draft').oninput();
  element('collapse-compose').click();
  expect(element('compose').hidden).toBe(true);
  expect(element('launch').disabled).toBe(true);
  await element('compose').onsubmit({ preventDefault() {} });
  expect(branch).not.toHaveBeenCalled();
  await press({ select: 'second' });
  await press({ select: 'first' });
  poll();
  await setImmediate();
  expect(element('compose').hidden).toBe(true);
  await press({ fork: 'first' });
  expect(element('draft').value).toBe('稍后再问');
  expect(element('launch').disabled).toBe(false);
  escape(true);
  expect(element('compose').hidden).toBe(false);
  escape();
  expect(element('compose').hidden).toBe(true);
  await press({ fork: 'first' });
  await press({ fork: 'first' });
  expect(element('compose').hidden).toBe(true);
});

it('defaults to the active agent and requires a new choice if that conversation changed under a draft', async () => {
  let sessionId = 'old';
  const { element, press, poll, branch } = await launch(async project => {
    const data = snapshot(project);
    data.tree.nodes.second!.sessions.push({ agentType: 'antigravity', sessionId, status: 'active' });
    return { ...data, tree: { ...data.tree, revision: sessionId === 'old' ? 1 : 2 },
      nativeForkAgents: ['antigravity', 'codex'] };
  });
  await press({ fork: 'second' });
  expect(element('branch-mode').textContent).toContain('原生 Fork');
  element('draft').value = '未发送的子问题';
  element('draft').oninput();
  sessionId = 'changed';
  poll();
  await setImmediate();
  await element('compose').onsubmit({ preventDefault() {} });
  expect(branch).not.toHaveBeenCalled();
  expect(element('compose').hidden).toBe(false);
  expect(element('draft').value).toBe('未发送的子问题');
  expect(element('notice').textContent).toContain('重新选择 Agent');
  await press({ agent: 'antigravity' });
  branch.mockResolvedValue('first');
  await element('compose').onsubmit({ preventDefault() {} });
  expect(branch).toHaveBeenCalledTimes(1);
});

it('restores and polls without writing the location of another tab, even with storage blocked', async () => {
  const { element, remember, poll, press } = await launch();
  expect(element('project').textContent).toBe('A');
  expect(element('detail').innerHTML).toContain('<h2>second</h2>');
  element('map').click();
  poll();
  await setImmediate();
  expect(remember).not.toHaveBeenCalled();
  await press({ select: 'first' });
  expect(remember).toHaveBeenCalledExactlyOnceWith({
    project: 'A', selection: { treeId: 'A', nodeId: 'first' }, viewedAt: expect.any(Number),
  });
});

it('uses the original action time when a delayed branch finishes in a background tab', async () => {
  const { element, remember, branch, press, advance } = await launch();
  branch.mockImplementation(async () => { advance(); return 'first'; });
  await press({ fork: 'second' });
  remember.mockClear();
  advance();
  element('draft').value = 'what next?';
  element('draft').oninput();
  await element('compose').onsubmit({ preventDefault() {} });
  expect(branch).toHaveBeenCalledTimes(1);
  expect(remember).toHaveBeenCalledExactlyOnceWith({
    project: 'A', selection: { treeId: 'A', nodeId: 'first' }, viewedAt: 2010,
  });
  expect(element('draft').value).toBe('');
  expect(element('compose').hidden).toBe(true);
});

it('updates the picker when a different client registers a project', async () => {
  const { element, remember, list } = await launch();
  list.mockReturnValue([...projects, { id: 'C', name: 'New project', path: '/C' }]);
  element('workspace').click();
  await setImmediate();
  expect(element('projects').innerHTML).toContain('New project');
  expect(element('project').textContent).toBe('A');
  expect(remember).not.toHaveBeenCalled();
});

it('keeps a slow manual project switch ahead of polling and remembers the restored node', async () => {
  const pending = delayedRead();
  const read = vi.fn(async (id: string) => id === 'B' ? pending.promise : snapshot(id));
  const { element, remember, poll, press } = await launch(read);
  element('workspace').click();
  const switching = press({ project: 'B' });
  poll();
  expect(read.mock.calls).toEqual([['A'], ['B']]);
  pending.resolve(snapshot('B'));
  await switching;
  expect(element('project').textContent).toBe('B');
  expect(remember).toHaveBeenCalledExactlyOnceWith({
    project: 'B', selection: { treeId: 'B', nodeId: 'second' }, viewedAt: expect.any(Number),
  });
});

it('ignores a late project response after cancelling, leaving the draft and the new dialog alone', async () => {
  const pending = delayedRead();
  const { element, remember, press } = await launch(async id => id === 'B' ? pending.promise : snapshot(id));
  await press({ fork: 'second' });
  remember.mockClear();
  element('draft').value = 'unsent';
  element('draft').oninput();
  element('workspace').click();
  const switching = press({ project: 'B' });
  element('cancel').click();
  element('new').click();
  pending.resolve(snapshot('B'));
  await switching;
  expect(element('project').textContent).toBe('A');
  expect(element('draft').value).toBe('unsent');
  expect(element('modal').open).toBe(true);
  expect(remember).not.toHaveBeenCalled();
});

it('offers the picker instead of a new root on a failed restore and can recover', async () => {
  const { element, press, remember } = await launch(async id => {
    if (id === 'A') throw new Error('unreadable project');
    return snapshot(id);
  });
  expect(element('modal').open).toBe(true);
  expect(element('error').textContent).toContain('unreadable project');
  expect(element('new').disabled).toBe(true);
  expect(remember).not.toHaveBeenCalled();
  await press({ project: 'B' });
  expect(element('modal').open).toBe(false);
  expect(element('new').disabled).toBe(false);
  expect(element('project').textContent).toBe('B');
});

it('boots into the interactive demo tree and 3-step onboarding bar when no projects exist, advancing and auto-collapsing on first branch', async () => {
  const elements = new Map<string, any>();
  let formEntries: Record<string, string> = {};
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      value: '', hidden: id === 'onboarding', open: false, style: {},
      classList: { toggle() {} }, setAttribute() {}, querySelector() { return null; },
      reportValidity: () => true,
      click() { this.onclick?.(); }, focus() {}, scrollIntoView() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return elements.get(id);
  };
  let click!: (event: unknown) => Promise<void>;
  const currentProjects: Array<{ id: string; name: string; path: string; notebook?: boolean }> = [];
  let notebookTree: any = null;
  let pickResponse: any = { status: 'unsupported', reason: '未检测到图形桌面' };
  const branchCalls: any[] = [];
  const document = {
    getElementById: element, querySelectorAll: () => [],
    onkeydown(_event: unknown) {},
    addEventListener(type: string, listener: typeof click) { if (type === 'click') click = listener; },
  };
  class MockFormData {
    [Symbol.iterator]() { return Object.entries(formEntries)[Symbol.iterator](); }
  }
  const demoTree = {
    treeId: 'st_demo0001',
    title: '示例课题',
    revision: 3,
    rootIds: ['d1'],
    nodes: {
      d1: {
        id: 'd1', displayCode: '1', title: '示例根问题', question: '示例完整问题',
        parentId: null, childIds: ['d1_1'], status: 'active',
        contextSummary: '示例背景', conclusionSummary: '', notes: [], references: [], sessions: [],
      },
      d1_1: {
        id: 'd1_1', displayCode: '1.1', title: '示例子问题', question: '示例子问题详情',
        parentId: 'd1', childIds: [], status: 'resolved',
        contextSummary: '', conclusionSummary: '示例结论', notes: [], references: [], sessions: [],
      },
    },
  };

  runInNewContext(script, {
    document, FormData: MockFormData,
    performance: { timeOrigin: 1000, now: () => 20 },
    crypto, AbortController, setTimeout() {}, clearTimeout() {}, setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    async fetch(route: string, options: { body: string }) {
      const body = JSON.parse(options.body);
      if (route === '/api/projects') return Response.json({ projects: currentProjects, remember: true });
      if (route === '/api/agents/doctor') return Response.json({
        overallStatus: 'ready',
        runtime: { available: true, source: 'bundled', version: '22.14.0', detail: '内置运行时' },
        agents: {
          antigravity: { status: 'ready', actionLabel: null, summary: '就绪', clientDetected: true, clientDir: '/agy', installed: true, installedVersion: '1.0.0', bundledVersion: '1.0.0', upToDate: true, filesComplete: true, nodeBinding: { valid: true, detail: 'ok' }, connection: { connected: true, detail: 'online' } },
          codex: { status: 'ready', actionLabel: null, summary: '就绪', cli: { found: true, detail: 'ok' }, auth: { state: 'logged_in', detail: 'ok' }, marketplace: { state: 'managed', detail: 'ok' }, plugin: { installed: true, enabled: true, installedVersion: '1.0.0', upToDate: true }, nodeBinding: { valid: true, detail: 'ok' } },
        },
      });
      if (route === '/api/demo') return Response.json({ tree: demoTree });
      if (route === '/api/projects/pick-folder') return Response.json(pickResponse);
      if (route === '/api/notebooks/create') {
        const nb = { id: 'nb-1', name: body.title, path: '/appdata/notebooks/' + body.title, notebook: true };
        currentProjects.push(nb);
        notebookTree = {
          treeId: 'st_real0001',
          title: body.title,
          revision: 1,
          rootIds: ['n_root0001'],
          nodes: {
            n_root0001: {
              id: 'n_root0001', displayCode: '1', title: body.title, question: body.question || body.title,
              parentId: null, childIds: [], status: 'active',
              contextSummary: '', conclusionSummary: '', notes: [], references: [], sessions: [],
            },
          },
        };
        return Response.json({ id: nb.id, path: nb.path, nodeId: 'n_root0001', projects: currentProjects });
      }
      if (route === '/api/tree') return Response.json({ tree: notebookTree, nativeForkAgents: ['codex', 'antigravity'] });
      if (route === '/api/remember') return Response.json({});
      if (route === '/api/branch') {
        branchCalls.push(body);
        notebookTree = {
          ...notebookTree,
          revision: 2,
          nodes: {
            ...notebookTree.nodes,
            n_root0001: { ...notebookTree.nodes.n_root0001, childIds: ['n_child001'] },
            n_child001: {
              id: 'n_child001', displayCode: '1.1', title: body.question, question: body.question,
              parentId: 'n_root0001', childIds: [], status: 'active',
              contextSummary: '', conclusionSummary: '', notes: [], references: [],
              sessions: [{ agentType: 'codex', sessionId: 'codex-1', status: 'active' }],
            },
          },
        };
        return Response.json({ nodeId: 'n_child001', navigation: { status: 'accepted' } });
      }
      throw new Error('Unexpected route: ' + route);
    },
  });
  await setImmediate();
  const press = (dataset: object) => click({ target: { closest: () => ({ dataset, classList: { contains: () => false } }) } });

  // 1. Cold start shows interactive demo tree + Step 1 onboarding without popping a blocking modal
  expect(element('modal').open).toBe(false);
  expect(element('project').textContent).toBe('示例课题（预览）');
  expect(element('onboarding').hidden).toBe(false);
  expect(element('onboarding').innerHTML).toContain('示例预览');
  expect(element('onboarding').innerHTML).toContain('data-action="new-notebook"');
  expect(element('tree').innerHTML).toContain('示例根问题');

  // Supports toggling list <-> mindmap view on the demo tree
  element('map').click();
  expect(element('zoom').hidden).toBe(false);
  element('list').click();
  expect(element('zoom').hidden).toBe(true);

  // Headless folder picker fallback opens modal and expands manual path input
  await press({ action: 'pick-folder' });
  expect(element('modal').open).toBe(true);
  expect(element('manual-path-wrap').open).toBe(true);
  expect(element('error').textContent).toContain('未检测到图形桌面');
  element('cancel').click();

  // Submitting demo composer redirects cleanly into creating a real notebook with question prefilled
  await press({ fork: 'd1' });
  element('draft').value = '我的第一个真实研究问题';
  element('draft').oninput();
  expect(element('launch-title').textContent).toContain('新建真实课题');
  await element('compose').onsubmit({ preventDefault() {} });
  expect(branchCalls).toHaveLength(0);
  expect(element('modal').open).toBe(true);
  expect(element('heading').textContent).toBe('新建科研笔记课题');
  expect(element('fields').innerHTML).toContain('我的第一个真实研究问题');

  // 2. Confirming notebook creation exits demo immediately and advances onboarding to Step 3
  formEntries = { title: '稀疏注意力课题', question: '我的第一个真实研究问题' };
  await element('confirm').onclick();
  await setImmediate();
  expect(element('modal').open).toBe(false);
  expect(element('project').textContent).toBe('稀疏注意力课题');
  expect(element('onboarding').hidden).toBe(false);
  expect(element('onboarding').innerHTML).not.toContain('示例预览');
  expect(element('onboarding').innerHTML).toContain('data-action="guide-fork"');

  // 3. Using guide-fork and sending the first real subquestion auto-collapses the onboarding bar
  await press({ action: 'guide-fork' });
  expect(element('compose').hidden).toBe(false);
  element('draft').value = '分层剪枝比例该如何设定？';
  element('draft').oninput();
  await element('compose').onsubmit({ preventDefault() {} });
  await setImmediate();
  expect(branchCalls).toHaveLength(1);
  expect(element('onboarding').hidden).toBe(true);
});

it('renders the M2 client health center pill, composer repair link, and one-click setup flow', async () => {
  const elements = new Map<string, any>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      value: '', hidden: id === 'doctor' || id === 'onboarding', open: false, style: {},
      classList: { toggle() {} }, setAttribute() {}, querySelector() { return null; },
      reportValidity: () => true,
      click() { this.onclick?.(); }, focus() {}, scrollIntoView() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return elements.get(id);
  };
  let click!: (event: unknown) => Promise<void>;
  const setupCalls: any[] = [];
  let doctorState: any = {
    overallStatus: 'action_needed',
    runtime: {
      available: true,
      source: 'bundled',
      version: '22.14.0',
      detail: '未安装系统 Node.js，自动使用内置私有运行时 v22.14.0',
    },
    agents: {
      antigravity: {
        status: 'action_needed',
        actionLabel: '一键安装',
        summary: '检测到 Antigravity 客户端，尚未安装 SessionTree 插件',
        clientDetected: true,
        clientDir: 'C:\\Users\\Alice\\.gemini\\antigravity',
        installed: false,
        installedVersion: null,
        bundledVersion: '2.0.0',
        upToDate: false,
        filesComplete: false,
        nodeBinding: { valid: false, detail: '插件尚未安装' },
        connection: { connected: false, detail: '尚未建立会话连接' },
      },
      codex: {
        status: 'action_needed',
        actionLabel: '一键修复',
        canMigrateMarketplace: false,
        summary: '原 Codex 本地插件源目录已失效，请点击一键修复迁移至持久目录',
        cli: { found: true, detail: 'codex-cli 0.180.0' },
        auth: { state: 'logged_in', detail: 'Logged in using ChatGPT' },
        marketplace: { state: 'broken', detail: '原插件源目录已丢失' },
        plugin: { installed: true, enabled: true, installedVersion: '1.0.0', upToDate: false },
        nodeBinding: { valid: false, detail: '需修复绑定' },
      },
    },
  };

  const document = {
    getElementById: element, querySelectorAll: () => [],
    onkeydown(_event: unknown) {},
    addEventListener(type: string, listener: typeof click) { if (type === 'click') click = listener; },
  };

  runInNewContext(script, {
    document,
    performance: { timeOrigin: 1000, now: () => 50 },
    crypto, AbortController, setTimeout() {}, clearTimeout() {}, setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    async fetch(route: string, options: { body: string }) {
      const body = JSON.parse(options.body);
      if (route === '/api/projects') return Response.json({ projects, lastProject: 'A', remember: true });
      if (route === '/api/tree') return Response.json(snapshot(body.project));
      if (route === '/api/remember') return Response.json({});
      if (route === '/api/agents/doctor') return Response.json(doctorState);
      if (route === '/api/agents/setup') {
        setupCalls.push(body);
        doctorState = {
          ...doctorState,
          overallStatus: 'ready',
          agents: {
            antigravity: {
              ...doctorState.agents.antigravity,
              status: 'ready',
              actionLabel: null,
              installed: true,
              installedVersion: '2.0.0',
              upToDate: true,
              filesComplete: true,
              summary: '插件 v2.0.0 已就绪，本地服务在线',
              nodeBinding: { valid: true, detail: '已绑定内置 node.exe' },
              connection: { connected: true, detail: '本地服务实时在线' },
            },
            codex: {
              ...doctorState.agents.codex,
              status: 'ready',
              actionLabel: null,
              summary: '插件 v2.0.0 已启用且登录正常',
              marketplace: { state: 'managed', detail: '已托管于持久应用目录' },
              plugin: { installed: true, enabled: true, installedVersion: '2.0.0', upToDate: true },
              nodeBinding: { valid: true, detail: '已绑定内置 node.exe' },
            },
          },
        };
        return Response.json({
          ok: true,
          results: {
            antigravity: { ok: true, message: 'Antigravity 插件已安装并完成在线热刷新。' },
            codex: { ok: true, message: '已迁移至持久应用目录并启用 session-tree@session-tree-local。' },
          },
          doctor: doctorState,
        });
      }
      throw new Error('Unexpected route: ' + route);
    },
  });
  await setImmediate();
  const press = (dataset: object) => click({ target: { closest: () => ({ dataset, classList: { contains: () => false } }) } });

  // 1. Top bar status pill warns that client setup is needed
  expect(element('doctor').hidden).toBe(false);
  expect(element('doctor').className).toContain('warn');
  expect(element('doctor').innerHTML).toContain('客户端待配置');

  // 2. Selecting an unconfigured agent in the branch composer shows an actionable repair button
  await press({ fork: 'second' });
  await press({ agent: 'antigravity' });
  expect(element('notice').hidden).toBe(false);
  expect(element('notice').innerHTML).toContain('打开体检一键安装');
  expect(element('notice').innerHTML).toContain('data-action="open-doctor"');

  // 3. Opening the health center via the composer button displays bundled runtime and both cards
  await press({ action: 'open-doctor' });
  await setImmediate();
  expect(element('modal').open).toBe(true);
  expect(element('heading').textContent).toBe('客户端连接体检与插件配置');
  expect(element('fields').innerHTML).toContain('内置私有运行时 node.exe（v22.14.0）');
  expect(element('fields').innerHTML).toContain('一键配置全部');

  // 4. Clicking one-click setup configures both targets, shows feedback, and flips pill to ready
  await press({ action: 'setup-all' });
  await setImmediate();
  expect(setupCalls).toEqual([{ project: 'A', targets: ['antigravity', 'codex'], migrateMarketplace: true }]);
  expect(element('fields').innerHTML).toContain('Antigravity 插件已安装并完成在线热刷新');
  expect(element('fields').innerHTML).toContain('已迁移至持久应用目录');
  expect(element('doctor').className).toContain('ready');
  expect(element('doctor').innerHTML).toContain('客户端已就绪');
});

it('expands the inline conclusion card with 0-token prefill when resolving/parking an empty node, supports 1-click skip, and toggles directly when conclusion exists', async () => {
  const elements = new Map<string, any>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      value: '', hidden: id === 'conclude' || id === 'compose' || id === 'onboarding', open: false, style: {},
      classList: { toggle() {} }, setAttribute() {}, querySelector() { return null; },
      click() { this.onclick?.({ preventDefault() {} }); }, focus() {}, scrollIntoView() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return elements.get(id);
  };
  let click!: (event: unknown) => Promise<void>;
  const edits: any[] = [];
  const summarizeCalls: any[] = [];
  let treeState: any = {
    treeId: 'st_m3000001',
    title: 'M3 结题测试',
    revision: 1,
    updatedAt: '2026-12-30T10:00:00.000Z',
    rootIds: ['n_active01', 'n_unbound1'],
    nodes: {
      n_active01: {
        id: 'n_active01', displayCode: '1', title: '带对话节点', question: '如何预提炼草稿？',
        parentId: null, childIds: [], status: 'active',
        contextSummary: '', conclusionSummary: '', notes: [], references: [],
        updatedAt: '2026-12-30T10:00:00.000Z',
        sessions: [{ agentType: 'antigravity', sessionId: 'agy-1', status: 'active' }],
      },
      n_unbound1: {
        id: 'n_unbound1', displayCode: '2', title: '无对话节点', question: '无会话如何平滑退化？',
        parentId: null, childIds: [], status: 'active',
        contextSummary: '', conclusionSummary: '', notes: [], references: [],
        updatedAt: '2026-12-30T10:00:00.000Z',
        sessions: [],
      },
    },
  };

  const document = {
    getElementById: element, querySelectorAll: () => [],
    onkeydown(_event: unknown) {},
    addEventListener(type: string, listener: typeof click) { if (type === 'click') click = listener; },
  };

  runInNewContext(script, {
    document,
    performance: { timeOrigin: 1000, now: () => 80 },
    crypto, AbortController, setTimeout() {}, clearTimeout() {}, setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    async fetch(route: string, options: { body: string }) {
      const body = JSON.parse(options.body);
      if (route === '/api/projects') return Response.json({ projects, lastProject: 'A', remember: true });
      if (route === '/api/agents/doctor') return Response.json({ overallStatus: 'ready', runtime: { available: true }, agents: { antigravity: {}, codex: {} } });
      if (route === '/api/tree') return Response.json({ tree: treeState, nativeForkAgents: ['codex', 'antigravity'] });
      if (route === '/api/remember') return Response.json({});
      if (route === '/api/summarize') {
        summarizeCalls.push(body);
        return Response.json({
          summary: '需求：验证 0 Token 预提炼\n进展：已直接提取最新进展，保留原格式方便删改。',
          agent: 'antigravity',
          hasSession: true,
        });
      }
      if (route === '/api/edit') {
        edits.push(body);
        const prev = treeState.nodes[body.nodeId];
        treeState = {
          ...treeState,
          revision: treeState.revision + 1,
          updatedAt: '2026-12-30T10:01:00.000Z',
          nodes: {
            ...treeState.nodes,
            [body.nodeId]: {
              ...prev,
              status: body.status,
              conclusionSummary: body.conclusion,
              updatedAt: '2026-12-30T10:01:00.000Z',
            },
          },
        };
        return Response.json({ nodeId: body.nodeId });
      }
      throw new Error('Unexpected route: ' + route);
    },
  });
  await setImmediate();
  const press = (dataset: object) => click({ target: { closest: () => ({ dataset, classList: { contains: () => false } }) } });

  // 1. Active node with session: clicking "标记已解决" expands inline #conclude and prefills 0-token draft
  expect(element('conclude').hidden).toBe(true);
  expect(element('detail').innerHTML).toContain('data-set-status="resolved"');
  await press({ setStatus: 'resolved' });
  await setImmediate();
  expect(element('conclude').hidden).toBe(false);
  expect(summarizeCalls).toEqual([{ project: 'A', treeId: 'st_m3000001', nodeId: 'n_active01' }]);
  expect(element('conclude-draft').value).toBe('需求：验证 0 Token 预提炼\n进展：已直接提取最新进展，保留原格式方便删改。');
  expect(element('conclude-hint').textContent).toContain('0 Token');

  // User edits the prefilled draft and confirms save
  element('conclude-draft').value = '定论：直接保留原格式预填，确认后写回问题树。';
  element('conclude-draft').oninput();
  await element('conclude-save').onclick({ preventDefault() {} });
  await setImmediate();
  expect(edits).toHaveLength(1);
  expect(edits[0]).toMatchObject({
    nodeId: 'n_active01',
    status: 'resolved',
    conclusion: '定论：直接保留原格式预填，确认后写回问题树。',
  });
  expect(element('conclude').hidden).toBe(true);

  // 2. Switching an already-concluded node back to active or parked updates directly without popping #conclude
  await press({ setStatus: 'parked' });
  await setImmediate();
  expect(element('conclude').hidden).toBe(true);
  expect(edits).toHaveLength(2);
  expect(edits[1]).toMatchObject({
    nodeId: 'n_active01',
    status: 'parked',
    conclusion: '定论：直接保留原格式预填，确认后写回问题树。',
  });

  // 3. Unbound node degrades gracefully without calling /api/summarize and supports 1-click skip
  await press({ select: 'n_unbound1' });
  await press({ setStatus: 'parked' });
  expect(element('conclude').hidden).toBe(false);
  expect(summarizeCalls).toHaveLength(1);
  expect(element('conclude-hint').textContent).toContain('跳过直接标记');
  await element('conclude-skip').onclick();
  await setImmediate();
  expect(edits).toHaveLength(3);
  expect(edits[2]).toMatchObject({
    nodeId: 'n_unbound1',
    status: 'parked',
    conclusion: '',
  });
  expect(element('conclude').hidden).toBe(true);
});

it('keeps an unregistered URL path inert until manual confirmation, even with a remembered project', async () => {
  const path = '/a/"><img src=x>';
  const read = vi.fn(async (id: string) => snapshot(id));
  const { element, replaceState, add, remember, poll } = await launch(read,
    '?openWorkspace=' + encodeURIComponent(path) + '&treeId=A&nodeId=first');
  expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/');
  expect(element('modal').open).toBe(true);
  expect(element('manual-path-wrap').open).toBe(true);
  expect(element('manual-path').value).toBe(path);
  expect(element('fields').innerHTML).not.toContain('<img');
  poll();
  expect(read).not.toHaveBeenCalled();
  expect(remember).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();
  element('manual-path').value = '/confirmed';
  await element('confirm').onclick();
  expect(add).toHaveBeenCalledExactlyOnceWith({ project: '', path: '/confirmed' });
  expect(element('project').textContent).toBe('C');
});

it('can cancel a case-distinct POSIX link or preview the sample without registering a project', async () => {
  const { element, press, add, remember } = await launch(undefined, '?openWorkspace=%2Fa');
  expect(element('manual-path').value).toBe('/a');
  element('cancel').click();
  element('workspace').click();
  await press({ project: 'A' });
  remember.mockClear();
  element('workspace').click();
  expect(element('fields').innerHTML).toContain('查看示例课题');
  await press({ action: 'view-demo' });
  expect(element('modal').open).toBe(false);
  expect(element('project').textContent).toBe('示例课题（预览）');
  expect(add).not.toHaveBeenCalled();
  expect(remember).not.toHaveBeenCalled();
  element('workspace').click();
  await press({ project: 'B' });
  expect(element('project').textContent).toBe('B');
});

it('focuses a pre-registered openWorkspace + nodeId, clears the address bar, and exposes #open-web exclusively in sidecar mode', async () => {
  // Part A: Standalone Web mode with ?openWorkspace=...&treeId=...&nodeId=...
  const elements = new Map<string, any>();
  const element = (id: string) => {
    if (!elements.has(id)) elements.set(id, {
      value: '', hidden: id === 'open-web' || id === 'doctor' || id === 'onboarding', open: false, style: {},
      classList: { toggle() {} }, setAttribute() {}, querySelector() { return null; },
      click() { this.onclick?.(); }, focus() {}, scrollIntoView() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return elements.get(id);
  };
  let click!: (event: unknown) => Promise<void>;
  const replaceState = vi.fn();
  const addProjectCalls: any[] = [];
  const rememberCalls: any[] = [];
  const allProjects = [...projects, { id: 'P_DEEP', name: 'DeepTopic', path: 'd:/Lab/DeepTopic/' }];

  runInNewContext(script, {
    document: {
      getElementById: element, querySelectorAll: () => [],
      onkeydown(_event: unknown) {},
      addEventListener(type: string, listener: typeof click) { if (type === 'click') click = listener; },
    },
    location: {
      pathname: '/',
      search: '?openWorkspace=D%3A%5CLab%5CDeepTopic&treeId=st_deep0001&nodeId=n_leaf0002',
      hash: '',
    },
    history: { replaceState },
    performance: { timeOrigin: 1000, now: () => 90 },
    crypto, AbortController, setTimeout() {}, clearTimeout() {}, setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
    async fetch(route: string, options: { body: string }) {
      const body = JSON.parse(options.body);
      if (route === '/api/projects') return Response.json({ projects: allProjects, lastProject: 'A', remember: true });
      if (route === '/api/agents/doctor') return Response.json({ overallStatus: 'ready', runtime: { available: true }, agents: { antigravity: {}, codex: {} } });
      if (route === '/api/add-project') {
        addProjectCalls.push(body);
        throw new Error('Unexpected workspace registration');
      }
      if (route === '/api/tree') {
        if (body.project === 'P_DEEP') {
          return Response.json({
            tree: {
              treeId: 'st_deep0001',
              revision: 2,
              rootIds: ['n_root0001'],
              nodes: {
                n_root0001: {
                  id: 'n_root0001', displayCode: '1', title: '深层课题主线', question: '主问题',
                  parentId: null, childIds: ['n_leaf0002'], status: 'active',
                  contextSummary: '', conclusionSummary: '', notes: [], references: [], sessions: [],
                },
                n_leaf0002: {
                  id: 'n_leaf0002', displayCode: '1.1', title: '侧栏定位目标节点', question: '子问题详情',
                  parentId: 'n_root0001', childIds: [], status: 'active',
                  contextSummary: '', conclusionSummary: '', notes: [], references: [], sessions: [],
                },
              },
            },
          });
        }
        return Response.json(snapshot(body.project));
      }
      if (route === '/api/remember') {
        rememberCalls.push(body);
        return Response.json({});
      }
      throw new Error('Unexpected route: ' + route);
    },
  });
  await setImmediate();

  expect(replaceState).toHaveBeenCalledExactlyOnceWith(null, '', '/');
  expect(addProjectCalls).toEqual([]);
  expect(element('project').textContent).toBe('DeepTopic');
  expect(element('detail').innerHTML).toContain('侧栏定位目标节点');
  // Does not overwrite views.json on initial deep-link open, preserving other tabs
  expect(rememberCalls).toHaveLength(0);
  // In web mode, #doctor is visible and #open-web stays hidden
  expect(element('doctor').hidden).toBe(false);
  expect(element('open-web').hidden).toBe(true);

  // Part B: Sidecar Panel mode exposes #open-web (and hides #doctor) and forwards current treeId/nodeId
  const panelElements = new Map<string, any>();
  const panelEl = (id: string) => {
    if (!panelElements.has(id)) panelElements.set(id, {
      value: '', hidden: id === 'open-web' || id === 'doctor' || id === 'onboarding', open: false, style: {},
      classList: { toggle() {} }, setAttribute() {}, querySelector() { return null; },
      click() { this.onclick?.(); }, focus() {}, scrollIntoView() {},
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return panelElements.get(id);
  };
  let panelCallbacks: any;
  const openWebCalls: any[] = [];
  runInNewContext(script, {
    sessionTreePanel: {
      start(cb: any) { panelCallbacks = cb; },
      openWeb: async (sel: any) => {
        openWebCalls.push(sel);
        return { ok: true, launched: true, url: 'http://127.0.0.1:3721/' };
      },
      refresh: async () => {},
      invoke: async () => ({}),
    },
    document: {
      getElementById: panelEl, querySelectorAll: () => [],
      onkeydown(_event: unknown) {},
      addEventListener() {},
    },
    performance: { timeOrigin: 1000, now: () => 100 },
    AbortController, setTimeout() {}, clearTimeout() {}, setInterval() {},
    localStorage: { getItem: () => null, setItem() {} },
  });
  panelCallbacks.render({
    workspacePath: 'D:\\Lab\\DeepTopic',
    workspaceName: 'DeepTopic',
    knownWorkspaces: [{ path: 'D:\\Lab\\DeepTopic', name: 'DeepTopic', hasTree: true }],
    endpointAvailable: true,
    activeNodeId: 'n_leaf0002',
    tree: {
      treeId: 'st_deep0001',
      title: '深层课题',
      revision: 2,
      rootIds: ['n_root0001'],
      nodes: {
        n_root0001: {
          id: 'n_root0001', displayCode: '1', title: '深层课题主线', question: '主问题',
          parentId: null, childIds: ['n_leaf0002'], status: 'active',
          contextSummary: '', conclusionSummary: '', notes: [], references: [], sessions: [],
        },
        n_leaf0002: {
          id: 'n_leaf0002', displayCode: '1.1', title: '侧栏定位目标节点', question: '子问题详情',
          parentId: 'n_root0001', childIds: [], status: 'active',
          contextSummary: '', conclusionSummary: '', notes: [], references: [], sessions: [],
        },
      },
    },
  });

  expect(panelEl('open-web').hidden).toBe(false);
  expect(panelEl('doctor').hidden).toBe(true);
  await panelEl('open-web').onclick();
  expect(openWebCalls).toEqual([{ treeId: 'st_deep0001', nodeId: 'n_leaf0002' }]);
  expect(panelEl('toast').textContent).toContain('网页导图');
});
