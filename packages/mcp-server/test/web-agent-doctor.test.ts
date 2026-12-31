import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_REQUIRED_FILES,
  CODEX_MARKETPLACE_NAME,
  CODEX_PLUGIN_ID,
  CODEX_REQUIRED_FILES,
  extractNodeFromHookCommand,
  renderAntigravityHooksConfig,
  renderCodexHooksConfig,
  resolveNodeRuntime,
  type AgentDoctorEnvironment,
} from '../src/web/agent-doctor.js';
import {
  resolveBundledNodePath,
  resolveManagedPluginsDir,
} from '../src/web/app-data.js';
import { createWebServer } from '../src/web/server.js';

async function seedFakeBundledPlugins(sourceRoot: string, version = '2.0.0') {
  const agyRoot = join(sourceRoot, 'antigravity');
  const codexRoot = join(sourceRoot, 'codex');
  await mkdir(join(sourceRoot, '.agents', 'plugins'), { recursive: true });
  await writeFile(
    join(sourceRoot, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: CODEX_MARKETPLACE_NAME,
      interface: { displayName: 'SessionTree Local' },
      plugins: [{ name: 'session-tree', source: { source: 'local', path: './codex' } }],
    }, null, 2),
    'utf8',
  );

  for (const rel of ANTIGRAVITY_REQUIRED_FILES) {
    const file = join(agyRoot, rel);
    await mkdir(dirname(file), { recursive: true });
    if (rel === 'plugin.json') {
      await writeFile(file, JSON.stringify({ name: 'session-tree', version }, null, 2), 'utf8');
    } else if (rel === 'mcp_config.json') {
      await writeFile(file, JSON.stringify({ mcpServers: { 'session-tree': { command: 'node', args: [] } } }), 'utf8');
    } else if (rel === 'hooks.json') {
      await writeFile(file, JSON.stringify({
        'session-tree-lifecycle': {
          SessionStart: [{ type: 'command', command: 'node ./dist/hook-cli.mjs', timeout: 10 }],
          PreInvocation: [{ type: 'command', command: 'node ./dist/hook-cli.mjs', timeout: 10 }],
        },
      }), 'utf8');
    } else {
      await writeFile(file, `// antigravity ${rel} v${version}\n`, 'utf8');
    }
  }

  for (const rel of CODEX_REQUIRED_FILES) {
    if (rel === '.mcp.json') continue;
    const file = join(codexRoot, rel);
    await mkdir(dirname(file), { recursive: true });
    if (rel === '.codex-plugin/plugin.json') {
      await writeFile(file, JSON.stringify({ name: 'session-tree', version }, null, 2), 'utf8');
    } else if (rel === 'hooks/hooks.json') {
      await writeFile(file, JSON.stringify({
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command: 'node "${PLUGIN_ROOT}/dist/hook-cli.mjs"', timeout: 10 }] }],
          UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "${PLUGIN_ROOT}/dist/hook-cli.mjs"', timeout: 10 }] }],
        },
      }), 'utf8');
    } else {
      await writeFile(file, `// codex ${rel} v${version}\n`, 'utf8');
    }
  }
}

describe('M2 Node runtime resolution and cross-platform hook command formatting', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'st-m2-rt-')));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('prefers system Node >= 20 over bundled node.exe, and falls back to bundled node.exe when system Node is missing or < 20', async () => {
    const appDataDir = join(dir, 'AppData', 'SessionTree');
    const sysBinDir = join(dir, 'Program Files', 'nodejs');
    const sysNode = join(sysBinDir, 'node.exe');
    const bundledNode = resolveBundledNodePath(appDataDir, 'win32')!;

    await mkdir(sysBinDir, { recursive: true });
    await mkdir(dirname(bundledNode), { recursive: true });
    await writeFile(sysNode, 'fake-sys-node', 'utf8');
    await writeFile(bundledNode, 'fake-bundled-node', 'utf8');

    // 1. System node is v22.12.0 -> picks system node
    const withSys22 = await resolveNodeRuntime({
      platform: 'win32',
      appDataDir,
      env: { PATH: sysBinDir },
      isElectron: true,
      execCommand: async (file) => ({
        stdout: file === sysNode ? '22.12.0\n' : '20.18.0\n',
        stderr: '',
      }),
    });
    expect(withSys22.available).toBe(true);
    expect(withSys22.source).toBe('system');
    expect(withSys22.executablePath).toBe(sysNode);
    expect(withSys22.version).toBe('22.12.0');

    // 2. System node is v18.19.0 (< 20) -> falls back to <appDataDir>/app/node.exe
    const withSys18 = await resolveNodeRuntime({
      platform: 'win32',
      appDataDir,
      env: { PATH: sysBinDir },
      isElectron: true,
      execCommand: async (file) => ({
        stdout: file === sysNode ? '18.19.0\n' : '20.18.1\n',
        stderr: '',
      }),
    });
    expect(withSys18.available).toBe(true);
    expect(withSys18.source).toBe('bundled');
    expect(withSys18.executablePath).toBe(bundledNode);
    expect(withSys18.version).toBe('20.18.1');
    expect(withSys18.systemNode.supported).toBe(false);

    // 3. No system node at all -> falls back to <appDataDir>/app/node.exe
    const withoutSys = await resolveNodeRuntime({
      platform: 'win32',
      appDataDir,
      env: { PATH: join(dir, 'empty-path') },
      isElectron: true,
      execCommand: async () => ({ stdout: '22.14.0\n', stderr: '' }),
    });
    expect(withoutSys.available).toBe(true);
    expect(withoutSys.source).toBe('bundled');
    expect(withoutSys.executablePath).toBe(bundledNode);

    // 4. Non-Windows without system Node >= 20 and Electron host -> available: false
    const unavailable = await resolveNodeRuntime({
      platform: 'darwin',
      appDataDir: join(dir, 'mac-appdata'),
      env: { PATH: join(dir, 'empty-path') },
      isElectron: true,
      execCommand: async () => {
        throw new Error('ENOENT');
      },
    });
    expect(unavailable.available).toBe(false);
    expect(unavailable.source).toBe('none');
  });

  it('renders and parses Windows and POSIX hook commands with spaces in user paths', () => {
    const winNode = "C:\\Users\\First Last\\AppData\\Local\\SessionTree\\app\\node.exe";
    const agyWin = JSON.parse(renderAntigravityHooksConfig(winNode, 'win32'));
    const agyWinCmd = agyWin['session-tree-lifecycle'].SessionStart[0].command as string;
    expect(agyWinCmd).toBe(`"${winNode}" ./dist/hook-cli.mjs`);
    expect(extractNodeFromHookCommand(agyWinCmd)).toBe(winNode);

    const codexWin = JSON.parse(renderCodexHooksConfig(winNode, 'win32'));
    const codexWinCmd = codexWin.hooks.SessionStart[0].hooks[0].command as string;
    expect(codexWinCmd.startsWith('& ')).toBe(true);
    expect(extractNodeFromHookCommand(codexWinCmd)).toBe(winNode);

    const posixNode = '/Users/Alice Bob/.nvm/versions/node/v22.11.0/bin/node';
    const codexPosix = JSON.parse(renderCodexHooksConfig(posixNode, 'darwin'));
    const codexPosixCmd = codexPosix.hooks.UserPromptSubmit[0].hooks[0].command as string;
    expect(extractNodeFromHookCommand(codexPosixCmd)).toBe(posixNode);
    expect(extractNodeFromHookCommand('node ./dist/hook-cli.mjs')).toBe('node');
  });
});

describe('M2 web server routes: POST /api/agents/doctor and POST /api/agents/setup', () => {
  let dir: string;
  let appDataDir: string;
  let pluginsSourceDir: string;
  let agyClientDir: string;
  let agyPluginsDir: string;
  let codexHomeDir: string;
  let bundledNode: string;
  let codexExe: string;

  let lsOnline = true;
  let refreshedMcpServers: string[] = [];
  let codexLoggedIn = true;
  let codexCliInstalled = true;
  let codexMarketplaces: Array<{ name: string; root: string }> = [];
  let codexInstalledPlugin: { version: string; enabled: boolean; installedPath: string } | null = null;
  let codexCommands: string[][] = [];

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
    dir = await realpath(await mkdtemp(join(tmpdir(), 'st-m2-web-')));
    appDataDir = join(dir, 'LocalAppData', 'SessionTree');
    pluginsSourceDir = join(dir, 'shipped-plugins');
    agyClientDir = join(dir, 'home', '.gemini', 'antigravity');
    agyPluginsDir = join(dir, 'home', '.gemini', 'config', 'plugins');
    codexHomeDir = join(dir, 'home', '.codex');
    bundledNode = resolveBundledNodePath(appDataDir, 'win32')!;
    codexExe = join(dir, 'WindowsApps', 'codex.exe');

    await seedFakeBundledPlugins(pluginsSourceDir, '2.0.0');
    await mkdir(dirname(bundledNode), { recursive: true });
    await writeFile(bundledNode, 'bundled-node-binary', 'utf8');
    await mkdir(agyClientDir, { recursive: true });
    await mkdir(join(agyClientDir, 'plugin_data', 'session-tree'), { recursive: true });
    await writeFile(
      join(agyClientDir, 'plugin_data', 'session-tree', 'runtime-endpoint.json'),
      JSON.stringify({ lsAddress: '127.0.0.1:41999', csrfToken: 'csrf-ok', updatedAt: new Date().toISOString() }),
      'utf8',
    );
    await mkdir(dirname(codexExe), { recursive: true });
    await writeFile(codexExe, 'fake-codex-exe', 'utf8');

    lsOnline = true;
    refreshedMcpServers = [];
    codexLoggedIn = true;
    codexCliInstalled = true;
    codexMarketplaces = [];
    codexInstalledPlugin = null;
    codexCommands = [];

    const doctorEnv: AgentDoctorEnvironment = {
      platform: 'win32',
      appDataDir,
      pluginsSourceDir,
      antigravityAppDataDir: agyClientDir,
      antigravityPluginsDir: agyPluginsDir,
      pluginDataDir: join(agyClientDir, 'plugin_data', 'session-tree'),
      codexHomeDir,
      // Simulate a clean Windows user PC with NO system Node.js on PATH
      env: { PATH: join(dir, 'no-system-node') },
      isElectron: true,
      resolveCodexCli: async () => {
        if (!codexCliInstalled) throw new Error('找不到 Codex CLI。');
        return { file: codexExe, args: [] };
      },
      fetchImpl: async (input, init) => {
        const target = String(input);
        if (!lsOnline) throw new Error('ECONNREFUSED');
        if (target.endsWith('/ListConversations')) {
          return Response.json({ conversations: [] });
        }
        if (target.endsWith('/RefreshMcpServers')) {
          const parsed = JSON.parse(String(init?.body ?? '{}'));
          refreshedMcpServers.push(parsed.serverName);
          return Response.json({});
        }
        return new Response('not found', { status: 404 });
      },
      execCommand: async (file, args, opts) => {
        if (file === bundledNode && args[0] === '-p') {
          return { stdout: '22.14.0\n', stderr: '' };
        }
        if (file === codexExe) {
          codexCommands.push(args);
          if (args[0] === '--version') return { stdout: 'codex-cli 0.180.0\n', stderr: '' };
          if (args[0] === 'login' && args[1] === 'status') {
            return { stdout: codexLoggedIn ? 'Logged in using ChatGPT\n' : 'Not logged in\n', stderr: '' };
          }
          if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'list') {
            return { stdout: JSON.stringify({ marketplaces: codexMarketplaces }), stderr: '' };
          }
          if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'remove') {
            codexMarketplaces = codexMarketplaces.filter((m) => m.name !== args[3]);
            return { stdout: '', stderr: '' };
          }
          if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
            const root = args[3] === '.' ? opts?.cwd ?? '' : args[3]!;
            codexMarketplaces.push({ name: CODEX_MARKETPLACE_NAME, root });
            return { stdout: '', stderr: '' };
          }
          if (args[0] === 'plugin' && args[1] === 'add' && args[2] === CODEX_PLUGIN_ID) {
            const market = codexMarketplaces.find((m) => m.name === CODEX_MARKETPLACE_NAME);
            if (!market) throw new Error('Marketplace not registered');
            const srcCodex = join(market.root, 'codex');
            const manifest = JSON.parse(await readFile(join(srcCodex, '.codex-plugin', 'plugin.json'), 'utf8'));
            const dest = join(codexHomeDir, 'plugins', 'cache', CODEX_MARKETPLACE_NAME, 'session-tree', manifest.version);
            await rm(dest, { recursive: true, force: true });
            await mkdir(dest, { recursive: true });
            await cp(srcCodex, dest, { recursive: true, force: true });
            codexInstalledPlugin = { version: manifest.version, enabled: true, installedPath: dest };
            return { stdout: JSON.stringify({ installedPath: dest }), stderr: '' };
          }
          if (args[0] === 'plugin' && args[1] === 'list') {
            const list = codexInstalledPlugin
              ? [{
                  pluginId: CODEX_PLUGIN_ID,
                  name: 'session-tree',
                  marketplaceName: CODEX_MARKETPLACE_NAME,
                  version: codexInstalledPlugin.version,
                  installed: true,
                  enabled: codexInstalledPlugin.enabled,
                }]
              : [];
            return { stdout: JSON.stringify({ installed: list, available: [] }), stderr: '' };
          }
        }
        throw new Error(`Unexpected command: ${file} ${args.join(' ')}`);
      },
    };

    server = await createWebServer({
      workspaces: [],
      assets: dir,
      appDataDir,
      doctorEnv,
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

  it('enforces 127.0.0.1 origin, POST method, and X-Session-Tree header on doctor and setup routes', async () => {
    for (const route of ['agents/doctor', 'agents/setup']) {
      const getRes = await fetch(url + route, { method: 'GET' });
      expect(getRes.status).toBe(403);

      const badOrigin = await fetch(url + route, {
        method: 'POST',
        headers: { ...headers, Origin: 'http://evil.localhost:3721' },
        body: '{}',
      });
      expect(badOrigin.status).toBe(403);

      const noHeader = await fetch(url + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(noHeader.status).toBe(403);
    }
  });

  it('diagnoses missing plugins on a zero-system-Node Windows PC and installs both hosts bound to bundled node.exe', async () => {
    // Works with zero open projects
    const initial = await post('agents/doctor');
    expect(initial.bundledVersion).toBe('2.0.0');
    expect(initial.runtime).toMatchObject({
      available: true,
      source: 'bundled',
      executablePath: bundledNode,
      version: '22.14.0',
    });
    expect(initial.overallStatus).toBe('action_needed');
    expect(initial.agents.antigravity).toMatchObject({
      status: 'action_needed',
      actionLabel: '一键安装',
      installed: false,
      connection: { connected: true, state: 'connected' },
    });
    expect(initial.agents.codex).toMatchObject({
      status: 'action_needed',
      actionLabel: '一键安装',
      cli: { found: true },
      auth: { state: 'logged_in' },
      marketplace: { state: 'not_registered' },
    });

    // Run one-click setup for both Antigravity and Codex
    const setup = await post('agents/setup', { targets: ['antigravity', 'codex'] });
    expect(setup.ok).toBe(true);
    expect(setup.runtimeUsed).toEqual({
      executablePath: bundledNode,
      source: 'bundled',
      version: '22.14.0',
    });
    expect(setup.results.antigravity?.ok).toBe(true);
    expect(setup.results.antigravity?.hotReloaded).toBe(true);
    expect(refreshedMcpServers).toEqual(['session-tree_session-tree']);
    expect(setup.results.codex?.ok).toBe(true);

    // Verify persistent managed plugin copies under <appDataDir>/plugins
    const managedDir = resolveManagedPluginsDir(appDataDir);
    expect(existsSync(join(managedDir, '.agents', 'plugins', 'marketplace.json'))).toBe(true);
    expect(existsSync(join(managedDir, 'codex', 'dist', 'mcp-server.mjs'))).toBe(true);

    // Verify Antigravity installed configs bind absolute bundled node.exe
    const agyInstalledDir = join(agyPluginsDir, 'session-tree');
    const agyMcp = JSON.parse(await readFile(join(agyInstalledDir, 'mcp_config.json'), 'utf8'));
    expect(agyMcp.mcpServers['session-tree'].command).toBe(bundledNode);
    const agyHooks = JSON.parse(await readFile(join(agyInstalledDir, 'hooks.json'), 'utf8'));
    expect(agyHooks['session-tree-lifecycle'].SessionStart[0].command).toBe(`"${bundledNode}" ./dist/hook-cli.mjs`);

    // Verify Codex installed configs bind absolute bundled node.exe with PowerShell & operator
    const codexInstalledPath = setup.results.codex.installedPath as string;
    const codexMcp = JSON.parse(await readFile(join(codexInstalledPath, '.mcp.json'), 'utf8'));
    expect(codexMcp.mcpServers['session-tree'].command).toBe(bundledNode);
    expect(codexMcp.mcpServers['session-tree'].args).toEqual([join(codexInstalledPath, 'dist', 'mcp-server.mjs')]);
    const codexHooks = JSON.parse(await readFile(join(codexInstalledPath, 'hooks', 'hooks.json'), 'utf8'));
    expect(codexHooks.hooks.SessionStart[0].hooks[0].command).toContain('& ');
    expect(extractNodeFromHookCommand(codexHooks.hooks.SessionStart[0].hooks[0].command)).toBe(bundledNode);

    // Returned doctor report immediately turns ready
    expect(setup.doctor.overallStatus).toBe('ready');
    expect(setup.doctor.agents.antigravity.status).toBe('ready');
    expect(setup.doctor.agents.codex.status).toBe('ready');
    expect(setup.doctor.agents.codex.marketplace.state).toBe('managed');
  });

  it('repairs broken Codex temporary marketplace roots, upgrades outdated Antigravity plugins, and detects stale LS caches', async () => {
    // 1. Seed an old v1.0.0 Antigravity plugin with bare "node" (broken when system has no Node) and turn LS offline
    lsOnline = false;
    const agyInstalledDir = join(agyPluginsDir, 'session-tree');
    await cp(join(pluginsSourceDir, 'antigravity'), agyInstalledDir, { recursive: true });
    await writeFile(
      join(agyInstalledDir, 'plugin.json'),
      JSON.stringify({ name: 'session-tree', version: '1.0.0' }),
      'utf8',
    );

    // 2. Seed a broken Codex marketplace pointing to a deleted user Downloads folder
    const deletedDownloadsDir = join(dir, 'DeletedDownloads', 'SessionTree-Plugins', 'plugins');
    codexMarketplaces = [{ name: CODEX_MARKETPLACE_NAME, root: deletedDownloadsDir }];

    const before = await post('agents/doctor');
    expect(before.agents.antigravity.status).toBe('action_needed');
    expect(before.agents.antigravity.actionLabel).toBe('一键修复');
    expect(before.agents.antigravity.nodeBinding.valid).toBe(false);
    expect(before.agents.antigravity.connection.state).toBe('stale');

    expect(before.agents.codex.status).toBe('action_needed');
    expect(before.agents.codex.marketplace.state).toBe('broken');
    expect(before.agents.codex.actionLabel).toBe('一键修复');

    // 3. Execute repair for both
    const repaired = await post('agents/setup', { targets: ['antigravity', 'codex'] });
    expect(repaired.ok).toBe(true);
    expect(repaired.results.codex.migratedFrom).toBe(deletedDownloadsDir);
    expect(codexCommands).toContainEqual(['plugin', 'marketplace', 'remove', CODEX_MARKETPLACE_NAME]);

    // Antigravity is upgraded to 2.0.0 with valid Node binding, and accurately shown as 'offline' (not broken, not falsely connected)
    expect(repaired.doctor.agents.antigravity).toMatchObject({
      status: 'offline',
      actionLabel: null,
      installedVersion: '2.0.0',
      upToDate: true,
      nodeBinding: { valid: true },
      connection: { connected: false, state: 'stale' },
    });
    expect(repaired.doctor.agents.codex).toMatchObject({
      status: 'ready',
      actionLabel: null,
      marketplace: { state: 'managed' },
    });
    expect(repaired.doctor.overallStatus).toBe('ready');
  });

  it('installs Antigravity cleanly without failing the whole request when Codex CLI is not installed on the machine', async () => {
    codexCliInstalled = false;
    const res = await post('agents/setup', { targets: ['antigravity', 'codex'] });
    expect(res.ok).toBe(false);
    expect(res.results.antigravity?.ok).toBe(true);
    expect(res.results.codex?.ok).toBe(false);
    expect(res.results.codex?.message).toContain('Codex');
    expect(res.doctor.agents.antigravity.status).toBe('ready');
    expect(res.doctor.agents.codex.cli.found).toBe(false);
    expect(res.doctor.overallStatus).toBe('partial');
  });
});
