import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, it, vi } from 'vitest';

const run = promisify(execFile);

async function withTray(test: (dir: string, exe: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'SessionTree tray '));
  const source = resolve('scripts/windows');
  const exe = join(dir, 'TrayMenuTests.exe');
  try {
    await run(join(process.env.SystemRoot!, 'Microsoft.NET/Framework/v4.0.30319/csc.exe'), [
      '/nologo', '/target:exe', '/main:TrayMenuTests', '/codepage:65001', '/reference:System.Windows.Forms.dll',
      '/reference:System.Drawing.dll', '/reference:Microsoft.CSharp.dll',
      '/win32icon:' + join(source, 'session-tree.ico'), '/out:' + exe,
      ...['SessionTree.cs', 'StartupShortcut.cs', 'TrayMenu.cs', 'test/TrayMenuTests.cs'].map(name => join(source, name)),
    ], { windowsHide: true, timeout: 15000 });
    await test(dir, exe);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
}

it.runIf(process.platform === 'win32')('toggles a background-only Windows login shortcut from the native menu', async () => {
  await withTray(async (dir, exe) => {
    await run(exe, [], { windowsHide: true, timeout: 10000 });
    const [off, on] = await Promise.all(['off.png', 'on.png'].map(file => readFile(join(dir, file))));
    expect(off.equals(on)).toBe(false);
  });
}, 30000);

it.runIf(process.platform === 'win32')('waits for outstanding work, reopens once and honours a second exit', async () => {
  await withTray(async (dir, exe) => {
    // Hold the child after stdin EOF, like a first turn still generating.
    await writeFile(join(dir, 'node.path'), process.execPath);
    await writeFile(join(dir, 'server.mjs'), `
      import { appendFileSync, existsSync } from 'node:fs';
      const id = existsSync('services.log') ? 2 : 1;
      appendFileSync('services.log', 'start' + id + '\\n');
      console.log('READY ' + (31000 + id));
      process.stdin.resume().on('end', () => {
        appendFileSync('services.log', 'stop' + id + '\\n');
        const timer = setInterval(() => {
          if (existsSync('done' + id)) clearInterval(timer);
        }, 30);
      });
      setTimeout(() => process.exit(1), 20000).unref();
    `);
    const key = randomUUID();
    const launch = (...args: string[]) => run(exe, [key, ...args], { cwd: dir, windowsHide: true, timeout: 18000 });
    const log = (name: string) => readFile(join(dir, name + '.log'), 'utf8').catch(() => '');
    const wait = (name: string, text: string) => vi.waitFor(async () => {
      expect((await log(name)).trim().split('\n').at(-1)).toContain(text);
    }, { interval: 40, timeout: 4000 });
    const finish = (id: number) => writeFile(join(dir, 'done' + id), '');
    const owner = launch('--background');
    try {
      await wait('status', '127.0.0.1:31001');
      await launch('--background');
      expect(await log('opens')).toBe('');
      await launch();
      await wait('opens', ':31001/');
      await launch('--exit');
      await wait('services', 'stop1');
      await launch();
      await wait('status', '重新打开');
      await launch();
      expect(await log('services')).toBe('start1\nstop1\n');
      await finish(1);
      await wait('opens', ':31002/');
      await launch('--exit');
      await wait('services', 'stop2');
      await launch();
      await wait('status', '重新打开');
      await launch('--exit');
      await wait('status', '正在退出');
      await finish(2);
      await owner;
      expect(await log('opens')).toBe('http://127.0.0.1:31001/\nhttp://127.0.0.1:31002/\n');
      expect(await log('services')).toBe('start1\nstop1\nstart2\nstop2\n');
    } finally {
      await Promise.all([finish(1), finish(2)]);
      await launch('--exit').catch(() => {});
      await owner.catch(() => {});
    }
  });
}, 40000);

it.runIf(process.platform === 'win32')('Setup stops running tray gracefully and cleans residual daemon before upgrade', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'SessionTree setup-stop '));
  const source = resolve('scripts/windows');
  const appDataDir = join(dir, 'AppData');
  const appDir = join(appDataDir, 'app');
  await mkdir(appDir, { recursive: true });

  const trayExe = join(appDir, 'SessionTree.exe');
  const setupTestExe = join(dir, 'SetupTests.exe');
  const driverCs = join(dir, 'SetupTests.cs');
  await writeFile(driverCs, `
using System;
internal static class SetupTests
{
    public static int Main(string[] args)
    {
        if (args.Length >= 3 && args[0] == "stop-tray")
        {
            bool ok = Setup.StopRunningTrayAndWait(args[1], args[2], 10000);
            Console.WriteLine(ok ? "STOP_TRAY_OK" : "STOP_TRAY_FAIL");
            return ok ? 0 : 1;
        }
        if (args.Length >= 2 && args[0] == "stop-daemon")
        {
            int pid = Setup.StopResidualDaemon(args[1], 6000);
            Console.WriteLine("STOP_DAEMON:" + pid);
            return 0;
        }
        if (args.Length >= 2 && args[0] == "wait-node")
        {
            string node = System.IO.Path.Combine(args[1], "app", "node.exe");
            using (var handle = System.IO.File.Create(node))
            {
                var watch = System.Diagnostics.Stopwatch.StartNew();
                Setup.StopResidualDaemon(args[1], 250);
                return watch.ElapsedMilliseconds >= 250 ? 0 : 1;
            }
        }
        return 2;
    }
}
`, 'utf8');

  const csc = join(process.env.SystemRoot!, 'Microsoft.NET/Framework/v4.0.30319/csc.exe');
  try {
    await Promise.all([
      run(csc, [
        '/nologo', '/target:exe', '/platform:x64', '/main:TrayMenuTests', '/codepage:65001',
        '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:Microsoft.CSharp.dll',
        '/out:' + trayExe,
        ...['SessionTree.cs', 'StartupShortcut.cs', 'TrayMenu.cs', 'test/TrayMenuTests.cs'].map(n => join(source, n)),
      ], { windowsHide: true, timeout: 15000 }),
      run(csc, [
        '/nologo', '/target:exe', '/platform:x64', '/main:SetupTests', '/codepage:65001',
        '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
        '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
        '/out:' + setupTestExe,
        join(source, 'Setup.cs'), driverCs,
      ], { windowsHide: true, timeout: 15000 }),
    ]);

    // 1. Test StopRunningTrayAndWait against a real tray + draining server
    await writeFile(join(appDir, 'node.path'), process.execPath);
    await writeFile(join(appDir, 'server.mjs'), `
      console.log('READY 31991');
      process.stdin.resume().on('end', () => {
        setTimeout(() => process.exit(0), 250);
      });
      setTimeout(() => process.exit(1), 15000).unref();
    `);
    const guid = randomUUID();
    const key = `Local\\SessionTree.Test.${guid}`;
    const owner = run(trayExe, [guid, '--background'], { cwd: appDir, windowsHide: true, timeout: 15000 });
    await vi.waitFor(async () => {
      const log = await readFile(join(appDir, 'status.log'), 'utf8').catch(() => '');
      expect(log).toContain('127.0.0.1:31991');
    }, { interval: 40, timeout: 5000 });

    const { stdout: trayStopOut } = await run(setupTestExe, ['stop-tray', key, appDir], {
      windowsHide: true,
      timeout: 15000,
    });
    expect(trayStopOut.trim()).toBe('STOP_TRAY_OK');
    await owner;

    // The tray has already removed its record, but its image can still be locked.
    await run(setupTestExe, ['wait-node', appDataDir], { windowsHide: true, timeout: 5000 });

    // 2. Test StopResidualDaemon kills server.mjs --daemon and cleans web-runtime.json
    const daemonScript = join(dir, 'server.mjs');
    const runtimeFile = join(appDataDir, 'web-runtime.json');
    await writeFile(daemonScript, `
      import { createServer } from 'node:http';
      import { writeFileSync } from 'node:fs';
      const srv = createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"projects":[]}');
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        writeFileSync(${JSON.stringify(runtimeFile)}, JSON.stringify({ port, pid: process.pid, startedAt: new Date().toISOString() }));
      });
    `, 'utf8');
    const daemon = spawn(process.execPath, [daemonScript, '--daemon'], {
      cwd: tmpdir(),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    const daemonPid = daemon.pid!;
    daemon.unref();
    try {
      await vi.waitFor(() => {
        expect(existsSync(runtimeFile)).toBe(true);
      }, { interval: 40, timeout: 4000 });

      const { stdout: daemonOut } = await run(setupTestExe, ['stop-daemon', appDataDir], {
        windowsHide: true,
        timeout: 10000,
      });
      expect(daemonOut.trim()).toBe(`STOP_DAEMON:${daemonPid}`);
      expect(existsSync(runtimeFile)).toBe(false);
      expect(() => process.kill(daemonPid, 0)).toThrow();
    } finally {
      try { process.kill(daemonPid); } catch { }
    }

    // 3. Test StopResidualDaemon refuses to kill a non-server.mjs process
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd: tmpdir(),
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    const unrelatedPid = unrelated.pid!;
    unrelated.unref();
    try {
      await writeFile(runtimeFile, JSON.stringify({ port: 31993, pid: unrelatedPid, startedAt: new Date().toISOString() }), 'utf8');
      const { stdout: skipOut } = await run(setupTestExe, ['stop-daemon', appDataDir], {
        windowsHide: true,
        timeout: 10000,
      });
      expect(skipOut.trim()).toBe('STOP_DAEMON:0');
      expect(existsSync(runtimeFile)).toBe(false);
      expect(() => process.kill(unrelatedPid, 0)).not.toThrow();
    } finally {
      const exited = new Promise<void>((resolveExit) => unrelated.once('exit', () => resolveExit()));
      try { process.kill(unrelatedPid); } catch { }
      await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 1500))]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
}, 45000);

it.runIf(process.platform === 'win32')('install-windows-tray installs bundled node.exe and binds selected agent plugins to it when system Node is absent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'st-tray-install-'));
  const stage = join(dir, 'stage');
  const stageWeb = join(stage, 'dist', 'web');
  const stagePlugins = join(stageWeb, 'plugins', 'antigravity');
  const appDataDir = join(dir, 'AppData', 'SessionTree');
  const agyPluginsDir = join(dir, 'home', '.gemini', 'config', 'plugins');
  await Promise.all([
    mkdir(join(stage, 'scripts'), { recursive: true }),
    mkdir(join(stagePlugins, 'dist'), { recursive: true }),
    mkdir(join(stagePlugins, 'assets'), { recursive: true }),
    mkdir(join(stagePlugins, 'rules'), { recursive: true }),
    mkdir(join(stagePlugins, 'sidecars', 'tree_panel'), { recursive: true }),
    mkdir(join(stagePlugins, 'skills', 'tree'), { recursive: true }),
    mkdir(join(stagePlugins, 'skills', 'subq'), { recursive: true }),
    mkdir(join(stagePlugins, 'skills', 'back'), { recursive: true }),
    mkdir(join(stageWeb, 'plugins', '.agents', 'plugins'), { recursive: true }),
    mkdir(join(stageWeb, 'plugins', 'codex', 'dist'), { recursive: true }),
  ]);

  try {
    await copyFile(resolve('scripts/install-windows-tray.mjs'), join(stage, 'scripts', 'install-windows-tray.mjs'));
    await build({
      entryPoints: [resolve('packages/mcp-server/src/web/agent-doctor.ts')],
      outfile: join(stage, 'dist', 'agent-doctor.mjs'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      banner: { js: "import { createRequire as __stCreateRequire } from 'node:module'; const require = __stCreateRequire(import.meta.url);" },
    });

    // Stage bundled node.exe (copy of current Node binary) and web files
    await copyFile(process.execPath, join(stageWeb, 'node.exe'));
    for (const f of ['SessionTree.exe', 'server.mjs', 'index.html', 'app.js', 'shared.css', 'styles.css', 'favicon.svg', 'icons.svg', 'NODE-LICENSE.txt', 'LICENSE', 'THIRD-PARTY-NOTICES.txt']) {
      await writeFile(join(stageWeb, f), `stub-${f}\n`, 'utf8');
    }
    await writeFile(join(stagePlugins, 'plugin.json'), JSON.stringify({ name: 'session-tree', version: '2.0.0' }), 'utf8');
    await writeFile(join(stagePlugins, 'mcp_config.json'), '{}', 'utf8');
    await writeFile(join(stagePlugins, 'hooks.json'), '{}', 'utf8');
    for (const rel of ['assets/logo.svg', 'rules/AGENTS.md', 'dist/mcp-server.mjs', 'dist/hook-cli.mjs', 'sidecars/tree_panel/main.mjs', 'sidecars/tree_panel/sidecar.json', 'skills/tree/SKILL.md', 'skills/subq/SKILL.md', 'skills/back/SKILL.md']) {
      await writeFile(join(stagePlugins, rel), `// ${rel}\n`, 'utf8');
    }

    const { stdout } = await run(
      join(stageWeb, 'node.exe'),
      ['scripts/install-windows-tray.mjs', '--bundled', '--no-shortcuts', '--setup-agents=antigravity'],
      {
        cwd: stage,
        windowsHide: true,
        timeout: 20000,
        env: {
          ...process.env,
          PATH: join(dir, 'empty-path'),
          SESSION_TREE_APP_DATA_DIR: appDataDir,
          SESSION_TREE_PLUGINS_DIR: agyPluginsDir,
          ANTIGRAVITY_APP_DATA_DIR: join(dir, 'home', '.gemini', 'antigravity'),
        },
      },
    );
    expect(stdout).toContain('SETUP_AGENT:antigravity:1:');

    const installedBundledNode = join(appDataDir, 'app', 'node.exe');
    expect(existsSync(installedBundledNode)).toBe(true);
    const agyMcp = JSON.parse(await readFile(join(agyPluginsDir, 'session-tree', 'mcp_config.json'), 'utf8'));
    expect(agyMcp.mcpServers['session-tree'].command).toBe(installedBundledNode);
    const agyHooks = JSON.parse(await readFile(join(agyPluginsDir, 'session-tree', 'hooks.json'), 'utf8'));
    expect(agyHooks['session-tree-lifecycle'].SessionStart[0].command).toBe(`"${installedBundledNode}" ./dist/hook-cli.mjs`);

    const upgrade = () => run(process.execPath, ['scripts/install-windows-tray.mjs', '--bundled', '--no-shortcuts'], {
      cwd: stage, windowsHide: true, timeout: 15000,
      env: { ...process.env, PATH: join(dir, 'empty-path'), SESSION_TREE_APP_DATA_DIR: appDataDir },
    });
    const app = join(appDataDir, 'app');
    const clientDir = join(app, 'plugins', 'codex');
    const oldImages = async () => (await readdir(app)).filter(name => /^node\.exe\.old\.\d+$/.test(name));
    const client = spawn(installedBundledNode, ['-e', "console.log('ready'); process.stdin.resume()"], {
      cwd: clientDir, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const exited = once(client, 'exit');
    try {
      await once(client.stdout, 'data');
      const original = await stat(installedBundledNode);
      await writeFile(join(app, 'node.exe.old.123'), 'unlocked');
      await writeFile(join(app, 'node.exe.old.keep'), 'unrelated');
      await upgrade();
      expect(await oldImages()).toEqual([]);
      expect((await stat(installedBundledNode)).ino).toBe(original.ino);
      expect(existsSync(join(app, 'node.exe.old.keep'))).toBe(true);

      await writeFile(join(stageWeb, 'plugins', 'codex', 'dist', 'mcp-server.mjs'), '// upgraded template');
      await writeFile(join(clientDir, '.mcp.json'), '{}');
      await appendFile(join(stageWeb, 'node.exe'), 'test runtime update');
      await upgrade();
      const history = await oldImages();
      expect(history).toHaveLength(1);
      expect((await stat(join(app, history[0]!))).ino).toBe(original.ino);
      expect((await stat(installedBundledNode)).size).toBeGreaterThan(original.size);
      expect(await readFile(join(clientDir, 'dist', 'mcp-server.mjs'), 'utf8')).toBe('// upgraded template');
      expect(existsSync(join(clientDir, '.mcp.json'))).toBe(false);
      expect((await run(installedBundledNode, ['-v'], { windowsHide: true })).stdout.trim()).toBe(process.version);
      await upgrade();
      expect(client.exitCode).toBeNull();
    } finally {
      client.stdin.end();
      await exited;
    }
    await upgrade();
    expect(await oldImages()).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }
}, 60000);
