import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTreeStore } from '@session-tree/core';
import { loadWorkspaceRegistry, recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import {
  allocateNotebookDirectory,
  resolveNotebooksDir,
  resolveSessionTreeAppDataDir,
  sanitizeNotebookFolderName,
} from '../src/web/app-data.js';
import { pickNativeFolder, type FolderPickOutcome } from '../src/web/folder-picker.js';
import { createWebServer } from '../src/web/server.js';

describe('M1 app-data paths and cross-platform native folder picker', () => {
  it('resolves platform-specific SessionTree app data directories', () => {
    expect(
      resolveSessionTreeAppDataDir({
        platform: 'win32',
        env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local' },
        home: 'C:\\Users\\Alice',
      }),
    ).toBe(join('C:\\Users\\Alice\\AppData\\Local', 'SessionTree'));

    expect(
      resolveSessionTreeAppDataDir({
        platform: 'win32',
        env: {},
        home: 'C:\\Users\\Alice',
      }),
    ).toBe(join('C:\\Users\\Alice', 'AppData', 'Local', 'SessionTree'));

    expect(
      resolveSessionTreeAppDataDir({
        platform: 'darwin',
        env: {},
        home: '/Users/alice',
      }),
    ).toBe(join('/Users/alice', '.session-tree'));

    expect(
      resolveSessionTreeAppDataDir({
        platform: 'linux',
        env: {},
        home: '/home/alice',
      }),
    ).toBe(join('/home/alice', '.session-tree'));
  });

  it('sanitizes notebook folder names across Windows and POSIX edge cases', () => {
    expect(sanitizeNotebookFolderName('  长上下文: 注意力/稀疏性?  ')).toBe('长上下文 注意力 稀疏性');
    expect(sanitizeNotebookFolderName('...???***...')).toBe('科研课题');
    expect(sanitizeNotebookFolderName('CON')).toBe('课题-CON');
    expect(sanitizeNotebookFolderName('com1.notes')).toBe('课题-com1.notes');
    expect(sanitizeNotebookFolderName('课题末尾带点... ')).toBe('课题末尾带点');
  });

  it('handles Windows, macOS, and Linux native folder picker outcomes and fallbacks', async () => {
    // Windows selected & cancelled
    await expect(
      pickNativeFolder({
        platform: 'win32',
        execImpl: async () => ({ stdout: 'D:\\Research\\课题A\r\n', stderr: '' }),
      }),
    ).resolves.toEqual({ status: 'selected', path: 'D:\\Research\\课题A' });

    await expect(
      pickNativeFolder({
        platform: 'win32',
        execImpl: async () => ({ stdout: '', stderr: '' }),
      }),
    ).resolves.toEqual({ status: 'cancelled' });

    // macOS selected & AppleScript (-128) user cancel
    await expect(
      pickNativeFolder({
        platform: 'darwin',
        execImpl: async () => ({ stdout: '/Users/alice/paper\n', stderr: '' }),
      }),
    ).resolves.toEqual({ status: 'selected', path: '/Users/alice/paper' });

    await expect(
      pickNativeFolder({
        platform: 'darwin',
        execImpl: async () => {
          throw Object.assign(new Error('Command failed'), { stderr: 'execution error: User canceled. (-128)' });
        },
      }),
    ).resolves.toEqual({ status: 'cancelled' });

    // Linux headless -> unsupported
    await expect(
      pickNativeFolder({
        platform: 'linux',
        env: {},
        execImpl: async () => ({ stdout: '/tmp', stderr: '' }),
      }),
    ).resolves.toMatchObject({ status: 'unsupported' });

    // Linux zenity ENOENT -> fallback to kdialog -> selected
    const tried: string[] = [];
    await expect(
      pickNativeFolder({
        platform: 'linux',
        env: { DISPLAY: ':0', HOME: '/home/alice' },
        execImpl: async (cmd) => {
          tried.push(cmd);
          if (cmd === 'zenity') throw Object.assign(new Error('not found'), { code: 'ENOENT' });
          return { stdout: '/home/alice/study\n', stderr: '' };
        },
      }),
    ).resolves.toEqual({ status: 'selected', path: '/home/alice/study' });
    expect(tried).toEqual(['zenity', 'kdialog']);

    // Linux dialog cancelled (exit code 1 with empty stdout)
    await expect(
      pickNativeFolder({
        platform: 'linux',
        env: { WAYLAND_DISPLAY: 'wayland-0' },
        execImpl: async () => {
          throw Object.assign(new Error('cancelled'), { code: 1, stdout: '' });
        },
      }),
    ).resolves.toEqual({ status: 'cancelled' });
  });
});

describe('M1 web server routes: pick-folder, lazy notebooks, and isolated demo tree', () => {
  let dir: string;
  let appDataDir: string;
  let pluginDataDir: string;
  let pickerImpl: ReturnType<typeof vi.fn<() => Promise<FolderPickOutcome>>>;
  let server: Awaited<ReturnType<typeof createWebServer>>;
  let url: string;
  const headers = { 'Content-Type': 'application/json', 'X-Session-Tree': 'web' };

  async function post(route: string, body: Record<string, unknown> = {}) {
    const res = await fetch(url + route, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error);
    return payload;
  }

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'st-m1-')));
    appDataDir = join(dir, 'appdata');
    pluginDataDir = join(dir, 'plugin');
    pickerImpl = vi.fn<() => Promise<FolderPickOutcome>>(async () => ({ status: 'cancelled' }));
    server = await createWebServer({
      workspaces: [],
      assets: dir,
      includeKnown: true,
      appDataDir,
      pluginDataDir,
      pickFolder: () => pickerImpl(),
      onAntigravityActivity: (info) => recordWorkspaceContext({ ...info, pluginDataDir }),
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr !== 'object') throw new Error('no address');
    url = `http://127.0.0.1:${addr.port}/api/`;
  });

  afterEach(async () => {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
  });

  it('enforces 127.0.0.1 origin and custom header checks on all M1 endpoints', async () => {
    for (const route of ['projects/pick-folder', 'notebooks/create', 'demo']) {
      const badOrigin = await fetch(url + route, {
        method: 'POST',
        headers: { ...headers, Origin: 'https://evil.example' },
        body: '{}',
      });
      expect(badOrigin.status).toBe(403);

      const missingHeader = await fetch(url + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(missingHeader.status).toBe(403);
    }
    expect(pickerImpl).not.toHaveBeenCalled();
  });

  it('keeps notebooks lazy until creation, deduplicates names, and rediscovers notebooks across restarts', async () => {
    const notebooksRoot = resolveNotebooksDir(appDataDir);
    expect(existsSync(notebooksRoot)).toBe(false);
    expect((await post('projects')).projects).toEqual([]);
    expect(existsSync(notebooksRoot)).toBe(false);

    const first = await post('notebooks/create', {
      title: '注意力稀疏性: 理论边界?',
      question: '多层注意力头裁剪后如何界定推理退化上界？',
    });
    expect(existsSync(notebooksRoot)).toBe(true);
    expect(first.projects).toHaveLength(1);
    expect(first.projects[0]).toMatchObject({
      id: first.id,
      path: first.path,
      name: '注意力稀疏性 理论边界',
      notebook: true,
    });

    const loaded = await new SessionTreeStore(first.path).load();
    expect(loaded?.title).toBe('注意力稀疏性: 理论边界?');
    expect(loaded?.rootIds).toEqual([first.nodeId]);
    expect(loaded?.nodes[first.nodeId]).toMatchObject({
      displayCode: '1',
      title: '注意力稀疏性: 理论边界?',
      question: '多层注意力头裁剪后如何界定推理退化上界？',
    });

    // Duplicate topic title allocates a clean -2 folder without overwriting the first notebook
    const second = await post('notebooks/create', { title: '注意力稀疏性: 理论边界?' });
    expect(second.path).not.toBe(first.path);
    expect(second.path.endsWith('注意力稀疏性 理论边界-2')).toBe(true);
    expect(second.projects).toHaveLength(2);

    // Restart a fresh web server pointed at the same appDataDir and verify auto-discovery
    const server2 = await createWebServer({
      workspaces: [],
      assets: dir,
      appDataDir,
      pluginDataDir: join(dir, 'empty-plugin'),
    });
    server2.listen(0, '127.0.0.1');
    await once(server2, 'listening');
    try {
      const port2 = (server2.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port2}/api/projects`, {
        method: 'POST',
        headers,
        body: '{}',
      });
      const data = await res.json();
      expect(data.projects).toHaveLength(2);
      expect(data.projects.every((p: { notebook?: boolean }) => p.notebook === true)).toBe(true);
    } finally {
      server2.close();
      server2.closeAllConnections();
    }
  });

  it('deduplicates concurrent pick-folder calls and registers the chosen local folder', async () => {
    const folder = join(dir, 'paper-repo');
    await mkdir(folder);

    let releasePick!: (outcome: FolderPickOutcome) => void;
    const deferred = new Promise<FolderPickOutcome>((resolve) => {
      releasePick = resolve;
    });
    pickerImpl.mockImplementationOnce(() => deferred);

    const p1 = post('projects/pick-folder');
    const p2 = post('projects/pick-folder');
    await vi.waitFor(() => expect(pickerImpl).toHaveBeenCalledTimes(1));
    releasePick({ status: 'selected', path: folder });
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(pickerImpl).toHaveBeenCalledTimes(1);
    expect(r1).toEqual(r2);
    expect(r1).toMatchObject({
      status: 'selected',
      path: folder,
      projects: [{ id: r1.id, path: folder, name: 'paper-repo' }],
    });
    expect(r1.projects[0].notebook).toBeUndefined();
    expect(loadWorkspaceRegistry(pluginDataDir).workspaces[0]?.workspacePath).toBe(folder);

    pickerImpl.mockResolvedValueOnce({ status: 'unsupported', reason: '无桌面环境' });
    await expect(post('projects/pick-folder')).resolves.toEqual({
      status: 'unsupported',
      reason: '无桌面环境',
    });
  });

  it('materializes the demo tree inside appDataDir/demo without leaking it into projects or workspaces.json', async () => {
    const { tree } = await post('demo');
    expect(tree.rootIds).toHaveLength(1);
    expect(Object.keys(tree.nodes).length).toBeGreaterThanOrEqual(5);
    expect(existsSync(join(appDataDir, 'demo', '.session-tree', 'tree.json'))).toBe(true);

    // Even if demo directory exists on disk and were recorded, listProjects never exposes it
    await recordWorkspaceContext({ pluginDataDir, workspacePath: join(appDataDir, 'demo') });
    expect((await post('projects')).projects).toEqual([]);
  });

  it('allocates unique notebook directories safely under concurrent creation', async () => {
    const root = join(appDataDir, 'notebooks');
    const [a, b, c] = await Promise.all([
      allocateNotebookDirectory(root, '并发课题'),
      allocateNotebookDirectory(root, '并发课题'),
      allocateNotebookDirectory(root, '并发课题'),
    ]);
    expect(new Set([a, b, c]).size).toBe(3);
  });
});
