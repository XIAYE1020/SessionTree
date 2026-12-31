import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import release from '../package.json' with { type: 'json' };
import { readWebRuntimeRecord, resolveSessionTreeAppDataDir, resolveWebRuntimePath, writeWebRuntimeRecord } from '../src/web/app-data.js';
import { ensureAndOpenWebApp, probeSessionTreeWeb, stopLocalWebService } from '../src/web/web-launcher.js';
import { daemonStopPath } from '../src/web/web-runtime.js';
import { compareSemver } from '../src/web/agent-doctor.js';

const run = promisify(execFile);
const children = new Set<ChildProcess>();
let dir: string, data: string, web: string, cli: string, env: NodeJS.ProcessEnv;

async function buildServer(outdir: string, version: string) {
  await build({
    entryPoints: { 'web/server': resolve('packages/mcp-server/src/web/main.ts'), cli: resolve('packages/mcp-server/src/web/cli.ts') },
    outdir, outExtension: { '.js': '.mjs' }, target: 'node20', format: 'esm', platform: 'node', bundle: true,
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    plugins: [{
      name: 'fixture-version',
      setup(builder) {
        builder.onLoad({ filter: /mcp-server[\\/]package\.json$/ }, () => ({
          contents: JSON.stringify({ version }), loader: 'json',
        }));
      },
    }],
  });
  await writeFile(join(outdir, 'web', 'index.html'), version);
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'st-runtime-')));
  const home = join(dir, 'home');
  await mkdir(home);
  env = {
    ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: home,
    ANTIGRAVITY_APP_DATA_DIR: join(home, 'agy'), CODEX_HOME: join(home, '.codex'),
  };
  data = resolveSessionTreeAppDataDir({ env, home });
  const dist = join(dir, '_npx', 'dist');
  web = join(dist, 'web', 'server.mjs');
  cli = join(dist, 'cli.mjs');
  await buildServer(dist, release.version);
  await writeFile(join(dir, '_npx', 'package.json'), JSON.stringify({ version: release.version }));
});

afterEach(async () => {
  await stopLocalWebService({ appDataDir: data, trayExePath: null }).catch(() => {});
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }
  children.clear();
  await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
});

async function start(entry: string, ...args: string[]) {
  const child = spawn(process.execPath, [entry, ...args], { env, cwd: dir, windowsHide: true });
  children.add(child);
  const [line] = await once(child.stdout, 'data');
  return { child, output: String(line) };
}

it('upgrades release candidates in numeric order and ignores build identifiers', () => {
  expect(compareSemver('2.0.0-rc.9', '2.0.0-rc.10')).toBeLessThan(0);
  expect(compareSemver('2.0.0-rc.10', '2.0.0')).toBeLessThan(0);
  expect(compareSemver('2.0.0', '2.0.0-rc.10')).toBeGreaterThan(0);
  expect(compareSemver('2.0.0+build-1', '2.0.0')).toBe(0);
});

it('keeps the dynamic tray port across both kinds of foreground session and repairs lost discovery data', async () => {
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  const busyPort = (occupied.address() as { port: number }).port;
  try {
    const tray = await start(web, '--tray', '--port=' + busyPort);
    const record = (await readWebRuntimeRecord(data))!;
    expect(record).toMatchObject({ mode: 'tray', pid: tray.child.pid, version: release.version });
    expect(tray.output.trim()).toBe('READY ' + record.port);
    expect(record.port).not.toBe(busyPort);
    const manual = await start(web, '--port=0');
    expect(await readWebRuntimeRecord(data)).toEqual(record);
    const exited = once(manual.child, 'exit');
    manual.child.kill();
    await exited;
    await new Promise<void>(done => occupied.close(() => done()));

    // Exercise the CLI's normal server.close() path as well as abrupt process exit.
    await run(process.execPath, ['--input-type=module', '-e', `
      const { runSessionTreeCli } = await import('./_npx/dist/cli.mjs');
      process.exitCode = await runSessionTreeCli(['--foreground', '--no-open', '--port=${busyPort}'],
        { keepForegroundAlive: false });
    `], { env, cwd: dir, windowsHide: true, timeout: 8000 });
    expect(await readWebRuntimeRecord(data)).toEqual(record);
    for (const lose of [
      () => rm(resolveWebRuntimePath(data)),
      () => writeFile(resolveWebRuntimePath(data), '{truncated'),
      () => writeFile(resolveWebRuntimePath(data), JSON.stringify({ ...record, port: busyPort, mode: 'foreground', pid: process.pid })),
    ]) {
      await lose();
      await vi.waitFor(async () => expect(await readWebRuntimeRecord(data)).toEqual(record), { timeout: 3500 });
    }
    expect(await ensureAndOpenWebApp({
      appDataDir: data, open: false, probeDefaultPort: false, version: '99.0.0', serverEntryPath: web,
    })).toMatchObject({ launched: false, port: record.port });
    const closed = once(tray.child, 'exit');
    tray.child.stdin.end();
    await closed;
    expect(await readWebRuntimeRecord(data)).toBeNull();
  } finally {
    if (occupied.listening) occupied.close();
  }
}, 25000);

it('protects a live daemon from a temporary foreground process and restores its deleted record', async () => {
  const { child } = await start(web, '--daemon', '--port=0');
  const record = (await readWebRuntimeRecord(data))!;
  expect(record).toMatchObject({ mode: 'daemon', pid: child.pid });
  const foreground = await start(web, '--port=0');
  expect(await readWebRuntimeRecord(data)).toEqual(record);
  await rm(resolveWebRuntimePath(data));
  await vi.waitFor(async () => expect(await readWebRuntimeRecord(data)).toEqual(record), { timeout: 3500 });
  const stopped = await stopLocalWebService({ appDataDir: data, trayExePath: null });
  expect(stopped.stoppedDaemonPid).toBe(child.pid);
  expect(foreground.child.exitCode).toBeNull();
}, 15000);

it('migrates an unversioned cache daemon after verifying its command line', async () => {
  const old = join(dir, 'old-cache', 'dist', 'web');
  await mkdir(old, { recursive: true });
  const entry = join(old, 'server.mjs');
  await writeFile(entry, `
    import { createServer } from 'node:http';
    const server = createServer((req, res) => res.end('{"projects":[]}'));
    server.listen(0, '127.0.0.1', () => console.log(server.address().port));
    process.on('SIGTERM', () => server.close());
  `);
  const { child, output } = await start(entry, '--daemon');
  const port = Number(output.trim());
  await writeWebRuntimeRecord(data, { pid: child.pid!, port, startedAt: new Date().toISOString() });
  const { stdout } = await run(process.execPath, [cli, '--no-open', '--json'], {
    env, cwd: dir, windowsHide: true, timeout: 18000,
  });
  expect(JSON.parse(stdout)).toMatchObject({ launched: true, port });
  expect(await readWebRuntimeRecord(data)).toMatchObject({ mode: 'daemon', version: release.version, port });
  expect(existsSync(join(data, 'app', 'server.mjs'))).toBe(true);
}, 25000);

it('drains an older daemon on upgrade, restarts at its port and refuses a downgrade', async () => {
  const old = join(dir, 'old');
  await buildServer(old, '1.9.9');
  const { child } = await start(join(old, 'web', 'server.mjs'), '--daemon', '--port=0');
  const first = (await readWebRuntimeRecord(data))!;
  expect(first).toMatchObject({ mode: 'daemon', pid: child.pid, version: '1.9.9' });
  const { port } = first;
  const launch = async () => {
    const { stdout } = await run(process.execPath, [cli, '--no-open', '--json'], {
      cwd: dir, env, timeout: 16000, windowsHide: true,
    });
    return JSON.parse(stdout);
  };
  // Leave the POST body unfinished until the old listener stops accepting new requests.
  const pending = request(`http://127.0.0.1:${port}/api/projects`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Tree': 'web', Connection: 'close' },
  });
  const response = once(pending, 'response');
  pending.write('{');
  const upgrade = launch();
  try {
    await vi.waitFor(() => expect(existsSync(daemonStopPath(data, first))).toBe(true), { timeout: 5000 });
    await vi.waitFor(async () => expect(await probeSessionTreeWeb(port)).toBe(false), { timeout: 3500 });
    expect(child.exitCode).toBeNull();
  } finally {
    pending.end('}');
  }
  const [result] = await response;
  let body = '';
  for await (const chunk of result) body += chunk;
  expect(JSON.parse(body)).toMatchObject({ version: '1.9.9', pid: first.pid });
  expect(await upgrade).toMatchObject({ launched: true, port });
  const second = (await readWebRuntimeRecord(data))!;
  expect(second).toMatchObject({ mode: 'daemon', port, version: release.version });
  expect(second.pid).not.toBe(first.pid);
  expect(child.exitCode).toBe(0);
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe(release.version);
  await writeFile(join(dir, '_npx', 'package.json'), JSON.stringify({ version: '1.8.0' }));
  expect(await launch()).toMatchObject({ launched: false, port });
  expect(await readWebRuntimeRecord(data)).toEqual(second);
}, 30000);
