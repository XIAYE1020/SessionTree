import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import { addRootNode, createEmptyTree, SessionTreeStore } from '@session-tree/core';
import { listenWebServer } from '../src/web/listener.js';
import { createWebServer } from '../src/web/server.js';

describe('Windows tray web service', () => {
  let dir: string;
  const servers = new Set<Server>();
  const track = (server: Server) => { servers.add(server); return server; };

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'st-tray-')));
  });
  afterEach(async () => {
    for (const server of servers) {
      server.closeAllConnections();
      if (server.listening) await new Promise<void>(done => server.close(() => done()));
    }
    servers.clear();
    await rm(dir, { force: true, recursive: true });
  });

  it('only falls back to another loopback port for the tray, never contacts the occupant', async () => {
    let contacted = false;
    const other = track(createServer((req, res) => { contacted = true; res.end(); }));
    const port = await listenWebServer(other, 0);
    await expect(listenWebServer(track(createServer()), port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    const tray = track(createServer((req, res) => res.end('ready')));
    const assigned = await listenWebServer(tray, port, new PassThrough());
    expect(assigned).not.toBe(port);
    expect(tray.address()).toMatchObject({ address: '127.0.0.1' });
    const url = 'http://127.0.0.1:' + assigned;
    expect(await (await fetch(url, { headers: { Connection: 'close' } })).text()).toBe('ready');
    expect(await (await fetch(url)).text()).toBe('ready');
    expect(contacted).toBe(false);
  });

  it('drains accepted work on tray exit while refusing new connections', async () => {
    const owner = new PassThrough();
    const server = track(createServer());
    const port = await listenWebServer(server, 0, owner);
    const started = once(server, 'request');
    const request = fetch('http://127.0.0.1:' + port, { headers: { Connection: 'close' } });
    const [, res] = await started;
    const closed = once(server, 'close');
    const eof = once(owner, 'end');
    owner.end();
    await eof;
    expect(server.listening).toBe(false);
    res.end('finished');
    expect(await (await request).text()).toBe('finished');
    await closed;
  });

  async function openTray(includeKnown = true) {
    const server = track(await createWebServer({
      workspaces: [], assets: dir, includeKnown, pluginDataDir: join(dir, 'plugin'),
      viewFile: join(dir, 'user', 'views.json'),
    }));
    const port = await listenWebServer(server, 0, new PassThrough());
    return async (route: string, body = {}) => {
      const response = await fetch('http://127.0.0.1:' + port + '/api/' + route, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Tree': 'web' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result;
    };
  }

  it('discovers projects registered after login without switching the current project or breaking isolation', async () => {
    const post = await openTray();
    const isolated = await openTray(false);
    const home = join(dir, 'home');
    await mkdir(home);
    const { id } = await post('add-project', { path: home });
    await post('remember', { project: id, selection: null });
    const path = join(dir, 'new');
    await mkdir(path);
    await recordWorkspaceContext({ pluginDataDir: join(dir, 'plugin'), workspacePath: path });
    expect((await post('projects')).projects).toHaveLength(1);
    const { doc } = addRootNode(createEmptyTree('new'), { title: 'New', question: 'New' });
    await new SessionTreeStore(path).save(doc);
    const result = await post('projects');
    expect(result).toMatchObject({ lastProject: id, projects: [{ id }, { path }] });
    expect(await post('projects')).toEqual(result);
    expect((await isolated('projects')).projects).toEqual([]);
    await rename(path, join(dir, 'moved'));
    expect((await post('projects')).projects).toEqual([result.projects[0]]);
  });

  it('starts without registering the launcher directory and restores stable node IDs across restarts', async () => {
    const post = await openTray();
    expect(await post('projects')).toEqual({ projects: [], remember: true });
    const path = join(dir, 'research');
    await mkdir(path);
    const { id: project } = await post('add-project', { path });
    await post('remember', { project, selection: null });
    expect(await readdir(path)).toEqual([]);
    await post('root', { project, title: 'One', question: 'One' });
    const { nodeId } = await post('root', { project, title: 'Two', question: 'Two' });
    const { tree } = await post('tree', { project });
    const file = join(path, '.session-tree', 'tree.json');
    const before = await readFile(file, 'utf8');
    await post('remember', { project, selection: { treeId: tree.treeId, nodeId } });
    const next = await openTray();
    const { lastProject, projects } = await next('projects');
    expect(projects).toMatchObject([{ id: lastProject, path }]);
    expect(lastProject).not.toBe(project);
    expect((await next('tree', { project: lastProject })).lastNode).toBe(nodeId);
    expect(await readFile(file, 'utf8')).toEqual(before);
    await next('delete', { project: lastProject, treeId: tree.treeId, nodeId, revision: tree.revision });
    expect((await next('tree', { project: lastProject })).lastNode).toBeUndefined();
  });

  it('does not switch projects on background reads or silently pick another project if the last directory vanished', async () => {
    const post = await openTray();
    for (const name of ['A', 'B']) {
      const path = join(dir, name);
      await mkdir(path);
      const { id } = await post('add-project', { path });
      await post('remember', { project: id, selection: null });
    }
    const { projects } = await post('projects');
    await post('tree', { project: projects[0].id });
    expect((await post('projects')).lastProject).toBe(projects[1].id);
    await rm(join(dir, 'B'), { recursive: true });
    expect(await post('projects')).toEqual({ remember: true, projects: [projects[0]] });
    const next = await openTray();
    expect(await next('projects')).toEqual({
      remember: true, projects: [{ name: 'A', id: expect.any(String), path: join(dir, 'A') }],
    });
  });

  it('keeps each project’s most recent click even if older saves arrive later', async () => {
    const post = await openTray();
    const a = join(dir, 'A'), b = join(dir, 'B');
    await Promise.all([mkdir(a), mkdir(b)]);
    const { id: project } = await post('add-project', { path: a });
    const { id: other } = await post('add-project', { path: b });
    const { nodeId: first } = await post('root', { project, title: 'First', question: 'First' });
    const { nodeId: second } = await post('root', { project, title: 'Second', question: 'Second' });
    const { tree } = await post('tree', { project });
    const select = (nodeId: string, viewedAt: number) =>
      post('remember', { project, selection: { treeId: tree.treeId, nodeId }, viewedAt });
    const now = Date.now();
    await post('remember', { project: other, selection: null, viewedAt: now });
    await select(second, now - 10);
    await select(first, now - 20);
    expect((await post('projects')).lastProject).toBe(other);
    expect((await post('tree', { project })).lastNode).toBe(second);
    const saved = JSON.parse(await readFile(join(dir, 'user', 'views.json'), 'utf8'));
    expect(saved).toEqual([{ path: b, selection: null },
      { path: a, selection: { treeId: tree.treeId, nodeId: second } }]);
    const reopened = await openTray();
    const { projects, lastProject } = await reopened('projects');
    expect(projects.find((p: { id: string }) => p.id === lastProject).path).toBe(b);
    expect((await reopened('tree', { project: projects.find((p: { path: string }) => p.path === a).id })).lastNode).toBe(second);
  });

  it('skips a damaged record without losing other positions or auto-opening a different directory', async () => {
    const path = join(dir, 'research');
    const file = join(dir, 'user', 'views.json');
    await mkdir(path);
    await mkdir(join(dir, 'user'));
    const valid = { path, selection: null }, invalid = { path: 7 };
    await writeFile(file, JSON.stringify([valid, invalid]));
    const post = await openTray();
    const { lastProject } = await post('projects');
    expect(lastProject).toBeTypeOf('string');
    await rename(path, join(dir, 'moved'));
    expect(await post('projects')).toEqual({ projects: [], remember: true });
    await rename(join(dir, 'moved'), path);
    expect((await post('projects')).lastProject).toBe(lastProject);
    await writeFile(file, JSON.stringify([invalid, valid]));
    const restart = await openTray();
    expect(await restart('projects')).toEqual({
      remember: true, projects: [{ name: 'research', id: expect.any(String), path }],
    });
  });

  it('drops only the owned listener if the tray process disappears', async () => {
    const owner = new PassThrough();
    const managed = track(createServer());
    const foreground = track(createServer());
    await listenWebServer(foreground, 0);
    await listenWebServer(managed, 0, owner);
    const closed = once(managed, 'close');
    owner.destroy();
    await closed;
    expect(foreground.listening).toBe(true);
  });
});
