import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

async function launchPanel(tree: object | null = null, onBranch?: () => object) {
  const source = await readFile(new URL('../../../plugins/antigravity/sidecars/tree_panel/app.js', import.meta.url), 'utf8');
  const ui = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
  const listeners = new Map<string, (event?: unknown) => void | Promise<void>>();
  const agents = ['codex', 'antigravity'].map(agent => ({
    dataset: { agent }, pressed: '',
    setAttribute(name: string, value: string) { if (name === 'aria-pressed') this.pressed = value; },
  }));
  const createElement = (id: string) => ({
    addEventListener(type: string, fn: () => void) { listeners.set(id + ':' + type, fn); },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    style: {}, dataset: {}, appendChild() {}, remove() {},
    innerHTML: '', open: false, value: '', checked: false, hidden: false, focus() {}, scrollIntoView() {},
    showModal() { this.open = true; }, close() { this.open = false; },
    querySelector: () => null, setAttribute() {}, textContent: '',
    querySelectorAll: (selector: string) => selector === '[data-agent]' ? agents : [],
    oninput() {}, onclick() {}, onsubmit(_event: unknown) {},
  });
  const fields = new Map<string, ReturnType<typeof createElement>>();
  const element = (id: string) => {
    if (!fields.has(id)) fields.set(id, createElement(id));
    return fields.get(id)!;
  };
  const requests: URLSearchParams[] = [];
  const branches: object[] = [];
  const sessions: object[] = [];
  const switches: string[] = [];
  const sidecar = {
    conversationId: 'chat-a',
    ui: { async toggleConversation(id: string) { switches.push(id); return true; } },
    getWorkspaceUris: async () => ['file:///scratch'],
    async fetch(url: string, init: { body: string }) {
      if (url === '/api/session') {
        sessions.push(JSON.parse(init.body));
        return { ok: true, json: async () => ({ ok: true, agent: 'antigravity', newSessionId: 'chat-b' }) };
      }
      if (url === '/api/branch-subquestion') {
        branches.push(JSON.parse(init.body));
        return { ok: true, json: async () => onBranch?.() ?? { ok: false, error: '模拟提交失败' } };
      }
      const query = new URL(url, 'http://localhost').searchParams;
      requests.push(query);
      return { ok: true, json: async () => ({
        conversationId: query.get('conversationId'),
        workspacePath: query.get('workspace') || 'project',
        knownWorkspaces: [{ name: 'Scratch', path: 'scratch' }], tree, etag: 'snapshot',
      }) };
    },
  };
  const window = { ...element('window'), sidecar, innerWidth: 400, innerHeight: 600 };
  const document = {
    ...element('document'), documentElement: element('root'), hidden: false,
    getElementById: element, createElement,
  };
  runInNewContext(source + '\n' + ui, {
    window, document, URLSearchParams, performance, AbortController, location: { search: '' }, getComputedStyle: () => ({ color: 'white' }),
    MutationObserver: class { observe() {} }, setTimeout() {}, clearTimeout() {},
  });
  await setImmediate();
  const click = (dataset: object) => listeners.get('document:click')!({
    target: { closest: () => ({ dataset, classList: { contains: () => false } }) },
  });
  return { requests, sidecar, window, listeners, element, agents, branches, switches, sessions, click };
}

it('opens the existing Antigravity conversation and sends no request when handoff is cancelled', async () => {
  const node = { id: 'b', title: 'B', question: 'B', status: 'active', notes: [], references: [], childIds: [],
    sessions: [{ agentType: 'antigravity', status: 'active', sessionId: 'chat-b' }] };
  const { element, click, sessions, switches, branches } = await launchPanel({
    treeId: 'demo', rootIds: ['b'], nodes: { b: node },
  });
  expect(element('tree').innerHTML).toContain('data-jump="b"');
  expect(element('tree').innerHTML).toContain('打开</button>');
  await click({ jump: 'b' });
  expect(element('detail').innerHTML).toContain('当前对话 · Antigravity');
  expect(element('detail').innerHTML).toContain('打开当前对话');
  expect(element('detail').innerHTML).toContain('用 Codex 接手');
  await click({ switch: 'codex' });
  expect(element('heading').textContent).toBe('用 Codex 接手当前问题？');
  expect(element('confirm').textContent).toBe('确认接手');
  element('cancel').onclick();
  expect(element('modal').open).toBe(false);
  expect(sessions).toEqual([{ workspacePath: 'project', treeId: 'demo', nodeRef: 'b', agent: 'antigravity', action: 'open' }]);
  expect(switches).toEqual(['chat-b']);
  expect(branches).toHaveLength(0);
  expect(element('compose').hidden).toBe(true);
});

it('opens a created child once, reveals it through filters and clears just the submitted draft', async () => {
  const base = { notes: [], references: [], question: 'Question', conclusionSummary: '', status: 'active', sessions: [], childIds: [] };
  const parent = { ...base, id: 'parent', displayCode: '1', title: 'Parent', childIds: [] as string[], sessions: [
    { agentType: 'antigravity', status: 'active', sessionId: 'current' },
  ] };
  const other = { ...base, id: 'other', displayCode: '2', title: 'Other' };
  const nodes: Record<string, object> = { parent, other };
  const tree = { treeId: 'demo', rootIds: ['parent', 'other'], nodes };
  const { element, click, switches, branches } = await launchPanel(tree, () => {
    parent.childIds.push('child');
    nodes.child = { ...base, id: 'child', displayCode: '1.1', parentId: 'parent', title: 'Child' };
    return { ok: true, agent: 'antigravity', nodeId: 'child', newSessionId: 'chat-child' };
  });
  await click({ fork: 'other' });
  element('draft').value = '稍后再问';
  element('draft').oninput();
  element('search').value = 'Parent';
  element('search').oninput();
  await click({ fork: 'parent' });
  element('draft').value = '继续追问';
  element('draft').oninput();
  const submit = () => element('compose').onsubmit({ preventDefault() {} });
  await Promise.all([submit(), submit()]);
  expect(branches).toHaveLength(1);
  expect(switches).toEqual(['chat-child']);
  expect(element('search').value).toBe('');
  expect(element('detail').innerHTML).toContain('<h2>Child</h2>');
  expect(element('compose').hidden).toBe(true);
  await click({ select: 'parent' });
  expect(element('draft').value).toBe('');
  await click({ select: 'other' });
  expect(element('draft').value).toBe('稍后再问');
});

it('keeps manual browsing while visible, then follows the chat in reused and restored panes', async () => {
  const { requests, sidecar, window, listeners, element, click } = await launchPanel();
  const chooseScratch = () => {
    element('workspace').onclick();
    return click({ project: 'scratch' });
  };
  const resize = async (width: number) => {
    window.innerWidth = width;
    listeners.get('window:resize')!();
    await setImmediate();
  };
  await chooseScratch();
  await setImmediate();
  await resize(440);
  expect(requests.at(-1)?.get('workspace')).toBe('scratch');
  await resize(0);
  await resize(400);
  expect(requests.at(-1)?.get('conversationId')).toBe('chat-a');
  expect(requests.at(-1)?.has('workspace')).toBe(false);
  await chooseScratch();
  await setImmediate();
  sidecar.conversationId = 'chat-b';
  await resize(410);
  expect(requests.at(-1)?.get('conversationId')).toBe('chat-b');
  expect(requests.at(-1)?.has('workspace')).toBe(false);
});

it('uses the common map, keeps drafts per parent and sends only the selected current source', async () => {
  const past = { agentType: 'antigravity', status: 'historical', sessionId: 'old' };
  const current = { agentType: 'codex', status: 'active', sessionId: 'current' };
  const base = { notes: [], references: [], childIds: [], question: 'Question', status: 'active' };
  const { element, agents, click, branches } = await launchPanel({
    treeId: 'demo', rootIds: ['first', 'second'], nodes: {
      first: { ...base, id: 'first', title: 'A', sessions: [past, current] },
      second: { ...base, id: 'second', title: 'B', sessions: [{ ...past, sessionId: 'older' }] },
    },
  });
  element('map').onclick();
  expect(element('tree').innerHTML.match(/class="agent-mark"/g)).toHaveLength(1);
  expect(element('tree').innerHTML).toContain('#st-icon-codex');
  expect(element('compose').hidden).toBe(true);
  await click({ fork: 'first' });
  expect(element('compose').hidden).toBe(false);
  expect(agents.map(a => a.pressed)).toEqual(['true', 'false']);
  expect(element('node-only-option').hidden).toBe(true);
  element('draft').value = '保留草稿';
  element('draft').oninput();
  await click({ agent: 'antigravity' });
  expect(agents.map(a => a.pressed)).toEqual(['false', 'true']);
  expect(element('node-only-option').hidden).toBe(false);
  element('node-only').checked = true;
  element('draft').oninput();
  await click({ select: 'second' });
  expect(element('compose').hidden).toBe(true);
  expect(element('draft').value).toBe('');
  expect(element('node-only-option').hidden).toBe(true);
  await click({ fork: 'first' });
  expect(element('draft').value).toBe('保留草稿');
  expect(element('node-only').checked).toBe(true);
  await element('compose').onsubmit({ preventDefault() {} });
  expect(branches).toEqual([{
    workspacePath: 'project', treeId: 'demo', parentNodeRef: 'first', question: '保留草稿',
    agent: 'antigravity', expectedSource: 'codex:current', nodeOnly: true,
  }]);
  expect(element('notice').textContent).toBe('模拟提交失败');
  expect(element('compose').hidden).toBe(false);
  expect(element('draft').value).toBe('保留草稿');
});
