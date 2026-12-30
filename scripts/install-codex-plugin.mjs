import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureCodexMcp } from './codex-mcp-config.mjs';
import { resolveWindowsCodex } from '../dist/windows-codex-cli.mjs';

const marketplaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../plugins');
const source = join(marketplaceRoot, 'codex');
const marketplace = 'session-tree-local';
const pluginId = `session-tree@${marketplace}`;
const required = [
  '.codex-plugin/plugin.json', '.mcp.json', 'hooks/hooks.json', 'assets/logo.svg',
  'dist/mcp-server.mjs', 'dist/hook-cli.mjs',
  ...['tree', 'subq', 'back'].map((skill) => `skills/${skill}/SKILL.md`),
];

let cli = { file: 'codex', args: [] };
function codex(...args) {
  const options = { cwd: marketplaceRoot, encoding: 'utf8', windowsHide: true };
  const res = spawnSync(cli.file, [...cli.args, ...args], options);
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(res.stderr || res.stdout || 'Codex CLI failed');
  return args.includes('--json') ? JSON.parse(res.stdout) : res.stdout;
}

function install() {
  // A release ZIP deliberately omits the build machine's absolute paths.
  if (!existsSync(join(source, '.mcp.json'))) configureCodexMcp(source, source);
  for (const file of required) {
    if (!existsSync(join(source, file))) throw new Error(`Missing ${file}. Run pnpm run build first.`);
  }
  const registered = codex('plugin', 'marketplace', 'list', '--json').marketplaces
    .find((item) => item.name === marketplace);
  if (registered && (!existsSync(registered.root) || realpathSync(registered.root) !== realpathSync(marketplaceRoot))) {
    throw new Error(`${marketplace} is registered at ${registered.root}. Update that copy or remove the old marketplace in Codex first.`);
  }
  if (!registered) codex('plugin', 'marketplace', 'add', '.');
  const { installedPath } = codex('plugin', 'add', pluginId, '--json');
  // Pin the command to the installed bundle, even when the repository moves.
  if (configureCodexMcp(source, installedPath)) codex('plugin', 'add', pluginId, '--json');
  const { installed } = codex('plugin', 'list', '--marketplace', marketplace, '--json');
  if (!installed.some((entry) => entry.pluginId === pluginId && entry.enabled)) {
    throw new Error(`Codex did not enable ${pluginId}.`);
  }
  for (const file of required) {
    if (!readFileSync(join(source, file)).equals(readFileSync(join(installedPath, file)))) {
      throw new Error(`Installed file does not match build: ${file}`);
    }
  }
  console.log(`✓ Codex enabled ${pluginId} and verified ${required.length} files in ${installedPath}`);
  console.log('Open a new Codex chat. Review optional hooks under Settings > Hooks or /hooks.');
}

try {
  if (process.platform === 'win32') cli = await resolveWindowsCodex();
  install();
} catch (error) {
  console.error('Codex installation failed:', error.message);
  process.exitCode = 1;
}
