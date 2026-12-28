import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

it('keeps manual browsing while visible, then follows the chat in reused and restored panes', async () => {
  const source = await readFile(new URL('../../../plugins/antigravity/sidecars/tree_panel/app.js', import.meta.url), 'utf8');
  const listeners = new Map<string, (event?: unknown) => void>();
  const element = (id: string) => ({
    addEventListener(type: string, fn: () => void) { listeners.set(id + ':' + type, fn); },
    classList: { add() {}, remove() {} },
    style: {}, dataset: {}, appendChild() {}, remove() {},
  });
  const requests: URLSearchParams[] = [];
  const sidecar = {
    conversationId: 'chat-a',
    getWorkspaceUris: async () => ['file:///scratch'],
    async fetch(url: string) {
      const query = new URL(url, 'http://localhost').searchParams;
      requests.push(query);
      return { ok: true, json: async () => ({
        conversationId: query.get('conversationId'),
        workspacePath: query.get('workspace') || 'project',
        knownWorkspaces: [], tree: null, etag: 'snapshot',
      }) };
    },
  };
  const window = { ...element('window'), sidecar, innerWidth: 400, innerHeight: 600 };
  const document = {
    ...element('document'), documentElement: element('root'), hidden: false,
    getElementById: element, createElement: element,
  };
  runInNewContext(source, {
    window, document, URLSearchParams, location: { search: '' }, getComputedStyle: () => ({ color: 'white' }),
    MutationObserver: class { observe() {} }, setTimeout() {}, clearTimeout() {},
  });
  await setImmediate();
  const chooseScratch = () => listeners.get('ws-select:change')!({ target: { value: 'scratch' } });
  const resize = async (width: number) => {
    window.innerWidth = width;
    listeners.get('window:resize')!();
    await setImmediate();
  };
  chooseScratch();
  await setImmediate();
  await resize(440);
  expect(requests.at(-1)?.get('workspace')).toBe('scratch');
  await resize(0);
  await resize(400);
  expect(requests.at(-1)?.get('conversationId')).toBe('chat-a');
  expect(requests.at(-1)?.has('workspace')).toBe(false);
  chooseScratch();
  await setImmediate();
  sidecar.conversationId = 'chat-b';
  await resize(410);
  expect(requests.at(-1)?.get('conversationId')).toBe('chat-b');
  expect(requests.at(-1)?.has('workspace')).toBe(false);
});
