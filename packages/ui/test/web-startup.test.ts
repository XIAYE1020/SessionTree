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
async function launch(read = async (id: string) => snapshot(id)) {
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
  const document = {
    getElementById: element, querySelectorAll: () => [],
    onkeydown(_event: unknown) {},
    addEventListener(type: string, listener: typeof click) { if (type === 'click') click = listener; },
  };
  runInNewContext(script, {
    document, performance: { timeOrigin: 1000, now: () => clock }, crypto, AbortController, setTimeout() {}, clearTimeout() {},
    setInterval(fn: typeof poll) { poll = fn; },
    localStorage: {
      getItem() { throw new Error('Storage disabled'); },
      setItem() { throw new Error('Storage disabled'); },
    },
    async fetch(route: string, options: { body: string }) {
      const body = JSON.parse(options.body);
      if (route === '/api/projects') return Response.json({ projects: list(), lastProject: 'A', remember: true });
      if (route === '/api/tree') return Response.json(await read(body.project));
      if (route === '/api/remember') { remember(body); return Response.json({}); }
      if (route === '/api/open') { open(body); return Response.json({ navigation: { status: 'accepted' } }); }
      if (route === '/api/branch') return Response.json({ nodeId: await branch(), navigation: { status: 'accepted' } });
      throw new Error('Unexpected request: ' + route);
    },
  });
  await setImmediate();
  return {
    element, remember, poll, branch, open, list, advance: () => { clock += 1000; },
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
