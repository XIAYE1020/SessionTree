import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  configureCodexMcp,
  renderCodexHooksJson,
  resolveInstallerNodePath,
  resolveManagedPluginsRoot,
} from './codex-mcp-config.mjs';
import { resolveWindowsCodex } from '../dist/windows-codex-cli.mjs';

const repoMarketplaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../plugins');
const marketplace = 'session-tree-local';
const pluginId = `session-tree@${marketplace}`;
const required = [
  '.codex-plugin/plugin.json', '.mcp.json', 'hooks/hooks.json', 'assets/logo.svg',
  'dist/mcp-server.mjs', 'dist/hook-cli.mjs',
  ...['tree', 'subq', 'back'].map((skill) => `skills/${skill}/SKILL.md`),
];

let cli = { file: 'codex', args: [] };
function codex(cwd, ...args) {
  const options = { cwd, encoding: 'utf8', windowsHide: true };
  const res = spawnSync(cli.file, [...cli.args, ...args], options);
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(res.stderr || res.stdout || 'Codex CLI failed');
  return args.includes('--json') ? JSON.parse(res.stdout) : res.stdout;
}

function sameRealPath(a, b) {
  if (!existsSync(a) || !existsSync(b)) return false;
  const ra = realpathSync(a).replace(/^\\\\\?\\/, '');
  const rb = realpathSync(b).replace(/^\\\\\?\\/, '');
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function install(nodeCommand) {
  const repoSource = join(repoMarketplaceRoot, 'codex');
  for (const file of required.filter((f) => f !== '.mcp.json')) {
    if (!existsSync(join(repoSource, file))) throw new Error(`Missing ${file}. Run pnpm run build first.`);
  }

  const registered = codex(repoMarketplaceRoot, 'plugin', 'marketplace', 'list', '--json').marketplaces
    .find((item) => item.name === marketplace);

  const managedRoot = resolveManagedPluginsRoot();
  let activeMarketplaceRoot = repoMarketplaceRoot;

  if (registered) {
    const cleanRoot = String(registered.root || '').replace(/^\\\\\?\\/, '');
    if (existsSync(managedRoot) && sameRealPath(cleanRoot, managedRoot)) {
      activeMarketplaceRoot = managedRoot;
    } else if (!existsSync(cleanRoot) || !sameRealPath(cleanRoot, repoMarketplaceRoot)) {
      throw new Error(`${marketplace} is registered at ${cleanRoot}. Update that copy, use the web Doctor to migrate, or remove the old marketplace in Codex first.`);
    }
  }

  const activeSource = join(activeMarketplaceRoot, 'codex');
  const inRepo = sameRealPath(activeMarketplaceRoot, repoMarketplaceRoot);
  if (!inRepo) {
    mkdirSync(join(activeMarketplaceRoot, '.agents', 'plugins'), { recursive: true });
    cpSync(
      join(repoMarketplaceRoot, '.agents', 'plugins', 'marketplace.json'),
      join(activeMarketplaceRoot, '.agents', 'plugins', 'marketplace.json'),
      { force: true },
    );
    cpSync(repoSource, activeSource, { recursive: true, force: true });
  }

  const hooksFile = join(activeSource, 'hooks', 'hooks.json');
  const originalHooks = inRepo ? readFileSync(hooksFile, 'utf8') : null;
  try {
    writeFileSync(hooksFile, renderCodexHooksJson(nodeCommand), 'utf8');
    if (!existsSync(join(activeSource, '.mcp.json'))) {
      configureCodexMcp(activeSource, activeSource, nodeCommand);
    }
    if (!registered) codex(activeMarketplaceRoot, 'plugin', 'marketplace', 'add', '.');
    const { installedPath } = codex(activeMarketplaceRoot, 'plugin', 'add', pluginId, '--json');
    // Pin the command to the installed bundle and resolved Node runtime.
    if (configureCodexMcp(activeSource, installedPath, nodeCommand)) {
      codex(activeMarketplaceRoot, 'plugin', 'add', pluginId, '--json');
    }
    const { installed } = codex(activeMarketplaceRoot, 'plugin', 'list', '--marketplace', marketplace, '--json');
    if (!installed.some((entry) => entry.pluginId === pluginId && entry.enabled)) {
      throw new Error(`Codex did not enable ${pluginId}.`);
    }
    for (const file of required) {
      if (!readFileSync(join(activeSource, file)).equals(readFileSync(join(installedPath, file)))) {
        throw new Error(`Installed file does not match build: ${file}`);
      }
    }
    console.log(`✓ Codex enabled ${pluginId} (Node: ${nodeCommand}) and verified ${required.length} files in ${installedPath}`);
    console.log('Open a new Codex chat. Review optional hooks under Settings > Hooks or /hooks.');
  } finally {
    if (inRepo && originalHooks !== null) {
      writeFileSync(hooksFile, originalHooks, 'utf8');
    }
  }
}

try {
  const nodeCommand = resolveInstallerNodePath();
  if (process.platform === 'win32') {
    cli = await resolveWindowsCodex(process.env, undefined, undefined, nodeCommand);
  }
  install(nodeCommand);
} catch (error) {
  console.error('Codex installation failed:', error.message);
  process.exitCode = 1;
}
