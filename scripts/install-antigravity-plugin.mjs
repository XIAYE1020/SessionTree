import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderAntigravityHooksJson,
  renderAntigravityMcpJson,
  resolveInstallerNodePath,
} from './codex-mcp-config.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const sourcePluginDir = resolve(rootDir, 'plugins', 'antigravity');
const builtServer = resolve(sourcePluginDir, 'dist', 'mcp-server.mjs');
const builtSidecar = resolve(sourcePluginDir, 'sidecars', 'tree_panel', 'main.mjs');

async function seedPluginRuntimeCaches() {
  const appData =
    process.env.ANTIGRAVITY_APP_DATA_DIR?.trim() ||
    join(homedir(), '.gemini', 'antigravity');
  const pluginDataDir = join(appData, 'plugin_data', 'session-tree');
  await mkdir(pluginDataDir, { recursive: true });

  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
  if (lsAddress && csrfToken) {
    await writeFile(
      join(pluginDataDir, 'runtime-endpoint.json'),
      JSON.stringify({ lsAddress, csrfToken, updatedAt: new Date().toISOString() }, null, 2) + '\n',
      'utf8',
    );
  }

  const cwd = resolve(process.cwd());
  const regPath = join(pluginDataDir, 'workspaces.json');
  let reg = { workspaces: [], conversationToWorkspace: {}, projectToWorkspace: {} };
  if (existsSync(regPath)) {
    try {
      reg = { ...reg, ...JSON.parse(readFileSync(regPath, 'utf8')) };
    } catch {
      // ignore invalid cache
    }
  }
  const filtered = (reg.workspaces || []).filter(
    (w) => String(w.workspacePath).toLowerCase() !== cwd.toLowerCase(),
  );
  reg.workspaces = [{ workspacePath: cwd, lastSeenAt: new Date().toISOString() }, ...filtered];
  if (process.env.ANTIGRAVITY_CONVERSATION_ID?.trim()) {
    reg.conversationToWorkspace[process.env.ANTIGRAVITY_CONVERSATION_ID.trim()] = cwd;
  }
  if (process.env.ANTIGRAVITY_PROJECT_ID?.trim()) {
    reg.projectToWorkspace[process.env.ANTIGRAVITY_PROJECT_ID.trim()] = cwd;
  }
  await writeFile(regPath, JSON.stringify(reg, null, 2) + '\n', 'utf8');
}

async function main() {
  if (!existsSync(builtServer) || !existsSync(builtSidecar)) {
    throw new Error(
      `Plugin bundle not found (${builtServer} / ${builtSidecar}). Please run "pnpm run build" first.`,
    );
  }

  const targetPluginsRoot =
    process.env.SESSION_TREE_PLUGINS_DIR?.trim() ||
    join(homedir(), '.gemini', 'config', 'plugins');
  const targetDir = join(targetPluginsRoot, 'session-tree');

  await mkdir(targetDir, { recursive: true });
  // Copy in-place with force:true instead of removing targetDir root, because on Windows
  // the active Antigravity MCP server / Sidecar process holds targetDir as its working directory.
  await cp(sourcePluginDir, targetDir, { recursive: true, force: true });

  const nodeCommand = resolveInstallerNodePath();
  await writeFile(join(targetDir, 'mcp_config.json'), renderAntigravityMcpJson(nodeCommand), 'utf8');
  await writeFile(join(targetDir, 'hooks.json'), renderAntigravityHooksJson(nodeCommand), 'utf8');

  // An extracted release is an installer directory, never a research project.
  if (!process.argv.includes('--no-workspace')) await seedPluginRuntimeCaches();
  await hotReloadRunningServices();

  console.log(`✓ Installed SessionTree plugin (with Sidecar UI) to: ${targetDir}`);
  console.log('  Manage in Antigravity: customization://session-tree');
  console.log('  Open Tree Side Pane:   sidecar://session-tree/tree_panel/');
}

async function hotReloadRunningServices() {
  let lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS?.trim();
  let csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim();

  if (!lsAddress || !csrfToken) {
    try {
      const appData =
        process.env.ANTIGRAVITY_APP_DATA_DIR?.trim() ||
        join(homedir(), '.gemini', 'antigravity');
      const epPath = join(appData, 'plugin_data', 'session-tree', 'runtime-endpoint.json');
      if (existsSync(epPath)) {
        const ep = JSON.parse(readFileSync(epPath, 'utf8'));
        lsAddress = lsAddress || ep.lsAddress;
        csrfToken = csrfToken || ep.csrfToken;
      }
    } catch {
      // ignore
    }
  }

  if (!lsAddress || !csrfToken) return;

  const headers = {
    'Content-Type': 'application/json',
    'x-codeium-csrf-token': csrfToken,
  };

  // Hot-refresh running MCP server binary (documented in mcp-app-development skill).
  // Note: Sidecar backend main.mjs watches its own bundle mtime and exits(0) so
  // SidecarManager (restart_policy: "always") respawns it with a fresh iframe URL automatically.
  try {
    const r = await fetch(
      `http://${lsAddress}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ serverName: 'session-tree_session-tree' }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (r.ok) console.log('✓ Refreshed live MCP server: session-tree_session-tree');
  } catch {
    // non-fatal if LS unreachable (e.g. installing outside Antigravity)
  }
}

main().catch((err) => {
  console.error('Install failed:', err);
  process.exit(1);
});
