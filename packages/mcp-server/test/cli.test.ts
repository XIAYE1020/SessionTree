import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANTIGRAVITY_REQUIRED_FILES,
  CODEX_REQUIRED_FILES,
  type AgentDoctorEnvironment,
} from '../src/web/agent-doctor.js';
import { runSessionTreeCli } from '../src/web/cli.js';
import { readWebRuntimeRecord, resolveSessionTreeAppDataDir } from '../src/web/app-data.js';
import { writeBundleNotices } from '../../../scripts/bundle-notices.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../..');

async function seedMockPlugins(pluginsDir: string, version = '2.0.0') {
  const agyDir = join(pluginsDir, 'antigravity');
  const codexDir = join(pluginsDir, 'codex');
  await mkdir(join(pluginsDir, '.agents', 'plugins'), { recursive: true });
  await writeFile(
    join(pluginsDir, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: 'session-tree-local',
      interface: { displayName: 'SessionTree Local' },
      plugins: [{ name: 'session-tree', source: { source: 'local', path: './codex' } }],
    }, null, 2),
    'utf8',
  );

  for (const rel of ANTIGRAVITY_REQUIRED_FILES) {
    const file = join(agyDir, rel);
    await mkdir(dirname(file), { recursive: true });
    if (rel === 'plugin.json') {
      await writeFile(file, JSON.stringify({ name: 'session-tree', version }), 'utf8');
    } else if (rel === 'mcp_config.json') {
      await writeFile(file, JSON.stringify({ mcpServers: { 'session-tree': { command: 'node', args: [] } } }), 'utf8');
    } else if (rel === 'hooks.json') {
      await writeFile(file, JSON.stringify({ 'session-tree-lifecycle': { SessionStart: [], PreInvocation: [] } }), 'utf8');
    } else {
      await writeFile(file, `// ${rel}\n`, 'utf8');
    }
  }

  for (const rel of CODEX_REQUIRED_FILES) {
    if (rel === '.mcp.json') continue;
    const file = join(codexDir, rel);
    await mkdir(dirname(file), { recursive: true });
    if (rel === '.codex-plugin/plugin.json') {
      await writeFile(file, JSON.stringify({ name: 'session-tree', version }), 'utf8');
    } else if (rel === 'hooks/hooks.json') {
      await writeFile(file, JSON.stringify({ hooks: { SessionStart: [], UserPromptSubmit: [] } }), 'utf8');
    } else {
      await writeFile(file, `// ${rel}\n`, 'utf8');
    }
  }
}

async function getFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  await new Promise<void>((done) => srv.close(() => done()));
  return port;
}

describe('session-tree CLI', () => {
  let dir: string;
  let webDir: string;
  let appDataDir: string;
  let agyClientDir: string;
  let agyPluginsDir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'st-cli-')));
    webDir = join(dir, 'web');
    appDataDir = join(dir, 'appData');
    agyClientDir = join(dir, 'home', '.gemini', 'antigravity');
    agyPluginsDir = join(dir, 'home', '.gemini', 'config', 'plugins');
    await mkdir(webDir, { recursive: true });
    await writeFile(join(webDir, 'server.mjs'), '// mock server\n', 'utf8');
    await seedMockPlugins(join(webDir, 'plugins'), '2.0.0');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  });

  it('prints help, version, doctor diagnostics, and auto-detects clients for setup', async () => {
    const out: string[] = [];
    const err: string[] = [];

    expect(await runSessionTreeCli(['--help'], {
      webDir, appDataDir, version: '2.0.0',
      stdout: (l) => out.push(l), stderr: (l) => err.push(l),
    })).toBe(0);
    expect(out.join('\n')).toContain('session-tree setup');

    out.length = 0;
    expect(await runSessionTreeCli(['--version'], {
      webDir, appDataDir, version: '2.0.0',
      stdout: (l) => out.push(l), stderr: (l) => err.push(l),
    })).toBe(0);
    expect(out).toEqual(['session-tree v2.0.0']);

    await mkdir(agyClientDir, { recursive: true });
    const doctorEnv: AgentDoctorEnvironment = {
      appDataDir,
      antigravityAppDataDir: agyClientDir,
      antigravityPluginsDir: agyPluginsDir,
      pluginDataDir: join(agyClientDir, 'plugin_data', 'session-tree'),
      codexHomeDir: join(dir, 'home', '.codex'),
      resolveCodexCli: async () => { throw new Error('Codex CLI not installed'); },
    };

    out.length = 0;
    const docCode = await runSessionTreeCli(['doctor', '--json'], {
      webDir, appDataDir, doctorEnv,
      stdout: (l) => out.push(l), stderr: (l) => err.push(l),
    });
    expect(docCode).toBe(0);
    const report = JSON.parse(out.join('\n'));
    expect(report.agents.antigravity.clientDetected).toBe(true);
    expect(report.agents.antigravity.installed).toBe(false);
    expect(report.agents.codex.cli.found).toBe(false);

    out.length = 0;
    const setupCode = await runSessionTreeCli(['setup', '--json'], {
      webDir, appDataDir, doctorEnv,
      stdout: (l) => out.push(l), stderr: (l) => err.push(l),
    });
    expect(setupCode).toBe(0);
    const setupRes = JSON.parse(out.join('\n'));
    expect(setupRes.ok).toBe(true);
    expect(setupRes.results.antigravity.ok).toBe(true);
    expect(setupRes.results.codex).toBeUndefined();
    expect(existsSync(join(agyPluginsDir, 'session-tree', 'mcp_config.json'))).toBe(true);
    expect(err).toEqual([]);
  });

  it('forwards --port, --workspace, and --no-open to ensureAndOpenWebApp and validates bad inputs', async () => {
    const ws = join(dir, 'research-ws');
    await mkdir(ws);
    const out: string[] = [];
    const err: string[] = [];
    const openBrowser = vi.fn(async () => {});
    const spawnBg = vi.fn();

    const badPort = await runSessionTreeCli(['--port=99999'], {
      webDir, appDataDir,
      stdout: (l) => out.push(l), stderr: (l) => err.push(l),
    });
    expect(badPort).toBe(1);
    expect(err[0]).toContain('无效端口号');

    err.length = 0;
    const code = await runSessionTreeCli(
      ['--port=4567', '--workspace', ws, '--no-open', '--json'],
      {
        webDir,
        appDataDir,
        stdout: (l) => out.push(l),
        stderr: (l) => err.push(l),
        webLauncherOverrides: {
          probeDefaultPort: false,
          fetchImpl: async (input) => {
            if (String(input).startsWith('http://127.0.0.1:4567/api/projects')) {
              return Response.json({ projects: [] });
            }
            if (String(input).startsWith('http://127.0.0.1:4567/api/add-project')) {
              return Response.json({ id: 'p1', projects: [{ id: 'p1', path: ws }] });
            }
            return new Response('not found', { status: 404 });
          },
          spawnBackground: spawnBg,
          openBrowser,
        },
      },
    );
    expect(code).toBe(0);
    expect(spawnBg).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();
    const res = JSON.parse(out.join('\n'));
    expect(res.port).toBe(4567);
    expect(res.url).toContain('openWorkspace=' + encodeURIComponent(ws));
  });

  it('packs an isolated zero-dependency npm tarball and executes doctor, web (--no-open), and stop end-to-end', async () => {
    const stagePkg = join(dir, 'pkg-stage');
    const unpackDir = join(dir, 'npm-unpack');
    const fakeAppData = join(dir, 'isolated-appdata');
    const fakeHome = join(dir, 'isolated-home');
    const ws = join(dir, 'sandbox-project');
    await Promise.all([
      mkdir(join(stagePkg, 'bin'), { recursive: true }),
      mkdir(join(stagePkg, 'dist', 'web'), { recursive: true }),
      mkdir(unpackDir, { recursive: true }),
      mkdir(fakeAppData, { recursive: true }),
      mkdir(join(fakeHome, '.gemini', 'antigravity'), { recursive: true }),
      mkdir(ws, { recursive: true }),
    ]);

    const esmBanner =
      "import { createRequire as __stCreateRequire } from 'node:module'; const require = __stCreateRequire(import.meta.url);";
    const bundles = await Promise.all([
      build({
        entryPoints: [resolve(repoRoot, 'packages/mcp-server/src/web/cli.ts')],
        absWorkingDir: repoRoot, metafile: true,
        outfile: join(stagePkg, 'dist', 'cli.mjs'),
        bundle: true, platform: 'node', format: 'esm', target: 'node20',
        banner: { js: esmBanner },
      }),
      build({
        entryPoints: [resolve(repoRoot, 'packages/mcp-server/src/web/main.ts')],
        absWorkingDir: repoRoot, metafile: true,
        outfile: join(stagePkg, 'dist', 'web', 'server.mjs'),
        bundle: true, platform: 'node', format: 'esm', target: 'node20',
        banner: { js: esmBanner },
      }),
    ]);
    await cp(resolve(repoRoot, 'packages/ui/web'), join(stagePkg, 'dist', 'web'), { recursive: true });
    await seedMockPlugins(join(stagePkg, 'dist', 'web', 'plugins'), '2.0.0');
    await cp(resolve(repoRoot, 'packages/cli/package.json'), join(stagePkg, 'package.json'));
    await cp(resolve(repoRoot, 'packages/cli/bin/session-tree.mjs'), join(stagePkg, 'bin', 'session-tree.mjs'));
    await cp(resolve(repoRoot, 'LICENSE'), join(stagePkg, 'LICENSE'));
    await cp(resolve(repoRoot, 'packages/cli/README.md'), join(stagePkg, 'README.md'));
    await cp(resolve(repoRoot, 'packages/cli/scripts'), join(stagePkg, 'scripts'), { recursive: true });
    await expect(execFileAsync(process.execPath, ['scripts/prepack.mjs'], { cwd: stagePkg, windowsHide: true }))
      .rejects.toMatchObject({ stderr: expect.stringContaining('THIRD-PARTY-NOTICES.txt') });
    await writeBundleNotices(repoRoot, bundles.map(b => b.metafile), join(stagePkg, 'THIRD-PARTY-NOTICES.txt'));

    const npmCache = join(dir, 'npm-cache');
    const npmRc = join(dir, 'empty.npmrc');
    await mkdir(npmCache, { recursive: true });
    await writeFile(npmRc, '', 'utf8');
    // .cmd needs cmd.exe on Windows. Keep the command constant and paths out of the shell.
    const windows = process.platform === 'win32';
    const { stdout: packOut } = await execFileAsync(windows ? process.env.ComSpec || 'cmd.exe' : 'npm',
      windows ? ['/d', '/c', 'npm.cmd pack'] : ['pack'], {
      cwd: stagePkg,
      windowsHide: true,
      timeout: 20000,
      env: {
        ...process.env,
        npm_config_cache: npmCache,
        npm_config_userconfig: npmRc,
        npm_config_pack_destination: unpackDir,
      },
    });
    const tgzName = packOut.trim().split(/\r?\n/).at(-1)!.trim();
    expect(tgzName).toMatch(/^session-tree-.*\.tgz$/);

    await execFileAsync('tar', ['-xzf', join(unpackDir, tgzName), '-C', unpackDir], {
      windowsHide: true,
      timeout: 15000,
    });

    const unpackedRoot = join(unpackDir, 'package');
    const unpackedPkg = JSON.parse(await readFile(join(unpackedRoot, 'package.json'), 'utf8'));
    expect(unpackedPkg.dependencies).toBeUndefined();
    expect(await readFile(join(unpackedRoot, 'THIRD-PARTY-NOTICES.txt'), 'utf8')).toMatch(/zod \d+\.[\s\S]*Copyright/);
    expect(existsSync(join(unpackedRoot, 'scripts', 'prepack.mjs'))).toBe(false);
    const binEntry = join(unpackedRoot, 'bin', 'session-tree.mjs');

    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      LOCALAPPDATA: fakeAppData,
      ANTIGRAVITY_APP_DATA_DIR: join(fakeHome, '.gemini', 'antigravity'),
      SESSION_TREE_PLUGINS_DIR: join(fakeHome, '.gemini', 'config', 'plugins'),
      CODEX_HOME: join(fakeHome, '.codex'),
      SESSION_TREE_CODEX_PATH: join(dir, 'missing-codex.exe'),
    };

    const { stdout: docJson } = await execFileAsync(process.execPath, [binEntry, 'doctor', '--json'], {
      cwd: unpackDir,
      env: isolatedEnv,
      windowsHide: true,
      timeout: 15000,
    });
    const doc = JSON.parse(docJson);
    expect(doc.bundledVersion).toBe('2.0.0');
    expect(doc.runtime.available).toBe(true);
    expect(doc.agents.antigravity.clientDetected).toBe(true);

    const { stdout: setupJson } = await execFileAsync(process.execPath, [binEntry, 'setup', 'antigravity', '--json'], {
      cwd: unpackDir,
      env: isolatedEnv,
      windowsHide: true,
      timeout: 15000,
    });
    expect(JSON.parse(setupJson).ok).toBe(true);
    expect(existsSync(join(fakeHome, '.gemini', 'config', 'plugins', 'session-tree', 'mcp_config.json'))).toBe(true);

    const port = await getFreePort();
    const dataDir = resolveSessionTreeAppDataDir({ env: isolatedEnv, home: fakeHome });
    const persistent = join(dataDir, 'app');
    try {
      const { stdout: startJson } = await execFileAsync(
        process.execPath,
        [binEntry, `--port=${port}`, '--workspace', ws, '--no-open', '--json'],
        {
          cwd: unpackDir,
          env: isolatedEnv,
          windowsHide: true,
          timeout: 20000,
        },
      );
      const started = JSON.parse(startJson);
      expect(started.launched).toBe(true);
      expect(started.port).toBe(port);
      const owner = await readWebRuntimeRecord(dataDir);
      expect(owner).toMatchObject({ mode: 'daemon', port, version: unpackedPkg.version });
      const launch = async () => {
        const { stdout } = await execFileAsync(process.execPath, [binEntry, '--no-open', '--json'], {
          cwd: unpackDir, env: isolatedEnv, windowsHide: true, timeout: 20000,
        });
        return JSON.parse(stdout);
      };
      expect(await launch()).toMatchObject({ launched: false, port });
      expect((await readWebRuntimeRecord(dataDir))?.pid).toBe(owner!.pid);

      // Simulate npm evicting the package's web directory. The running server must own no handles there.
      const cached = join(unpackedRoot, 'dist', 'web');
      const evicted = join(dir, 'evicted');
      await rename(cached, evicted);
      for (const file of ['server.mjs', 'app.js', 'plugins/.agents/plugins/marketplace.json', 'plugins/codex/dist/mcp-server.mjs']) {
        expect(await readFile(join(persistent, file))).toEqual(await readFile(join(evicted, file)));
      }
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toContain('SessionTree');

      const projectsRes = await fetch(`http://127.0.0.1:${port}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Session-Tree': 'web' },
        body: '{}',
      });
      expect(projectsRes.ok).toBe(true);
      const projectsBody = (await projectsRes.json()) as { projects: Array<{ path: string }> };
      expect(projectsBody).toMatchObject({ version: unpackedPkg.version, mode: 'daemon', pid: owner!.pid });
      expect(projectsBody.projects.some((p) => p.path === ws)).toBe(true);
      await rename(evicted, cached);
    } finally {
      const { stdout: stopOut } = await execFileAsync(process.execPath, [binEntry, 'stop', '--json'], {
        cwd: unpackDir,
        env: isolatedEnv,
        windowsHide: true,
        timeout: 15000,
      });
      expect(JSON.parse(stopOut).stoppedDaemonPid).toBeTypeOf('number');
    }
  }, 60000);
});
