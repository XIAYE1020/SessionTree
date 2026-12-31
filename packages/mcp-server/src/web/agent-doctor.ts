import { execFile as execFileCb } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  AntigravityConversationClient,
  resolveAntigravityEndpoint,
} from '@session-tree/adapter-antigravity';
import { resolveWindowsCodex, type CodexCliCommand } from '@session-tree/adapter-codex/cli';
import {
  resolveBundledNodePath,
  resolveManagedPluginsDir,
  resolveSessionTreeAppDataDir,
} from './app-data.js';

const execFileAsync = promisify(execFileCb);

export type AgentTarget = 'antigravity' | 'codex';
export const MIN_NODE_MAJOR = 20;
export const CODEX_MARKETPLACE_NAME = 'session-tree-local';
export const CODEX_PLUGIN_ID = `session-tree@${CODEX_MARKETPLACE_NAME}`;

export const ANTIGRAVITY_REQUIRED_FILES = [
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'assets/logo.svg',
  'rules/AGENTS.md',
  'dist/mcp-server.mjs',
  'dist/hook-cli.mjs',
  'sidecars/tree_panel/main.mjs',
  'sidecars/tree_panel/sidecar.json',
  'skills/tree/SKILL.md',
  'skills/subq/SKILL.md',
  'skills/back/SKILL.md',
] as const;

export const CODEX_REQUIRED_FILES = [
  '.codex-plugin/plugin.json',
  '.mcp.json',
  'hooks/hooks.json',
  'assets/logo.svg',
  'dist/mcp-server.mjs',
  'dist/hook-cli.mjs',
  'skills/tree/SKILL.md',
  'skills/subq/SKILL.md',
  'skills/back/SKILL.md',
] as const;

export interface ExecCommandResult {
  stdout: string;
  stderr: string;
}

export type ExecCommandFn = (
  file: string,
  args: string[],
  options?: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv },
) => Promise<ExecCommandResult>;

export interface ResolvedNodeRuntime {
  available: boolean;
  executablePath: string | null;
  source: 'system' | 'bundled' | 'process' | 'none';
  version: string | null;
  major: number | null;
  systemNode: {
    found: boolean;
    path: string | null;
    version: string | null;
    major: number | null;
    supported: boolean;
  };
  bundledNode: {
    supportedPlatform: boolean;
    expectedPath: string | null;
    exists: boolean;
    version: string | null;
    major: number | null;
    supported: boolean;
  };
  detail: string;
}

export interface NodeBindingDiagnostic {
  valid: boolean;
  mcpCommand: string | null;
  hookCommand: string | null;
  usesBareNode: boolean;
  detail: string;
}

export interface AntigravityDoctorStatus {
  agent: 'antigravity';
  status: 'ready' | 'offline' | 'action_needed';
  actionLabel: string | null;
  summary: string;
  clientDetected: boolean;
  clientDir: string;
  pluginDir: string;
  installed: boolean;
  installedVersion: string | null;
  bundledVersion: string;
  upToDate: boolean;
  filesComplete: boolean;
  missingFiles: string[];
  nodeBinding: NodeBindingDiagnostic;
  connection: {
    connected: boolean;
    state: 'connected' | 'stale' | 'unconfigured';
    lsAddress: string | null;
    detail: string;
  };
}

export interface CodexDoctorStatus {
  agent: 'codex';
  status: 'ready' | 'action_needed';
  actionLabel: string | null;
  canMigrateMarketplace: boolean;
  summary: string;
  cli: {
    found: boolean;
    executable: string | null;
    version: string | null;
    detail: string;
  };
  auth: {
    state: 'logged_in' | 'logged_out' | 'unknown';
    detail: string;
  };
  marketplace: {
    state: 'managed' | 'external' | 'broken' | 'not_registered';
    name: typeof CODEX_MARKETPLACE_NAME;
    registeredRoot: string | null;
    managedRoot: string;
    detail: string;
  };
  plugin: {
    installed: boolean;
    enabled: boolean;
    installedVersion: string | null;
    bundledVersion: string;
    upToDate: boolean;
    installedPath: string | null;
    filesComplete: boolean;
    missingFiles: string[];
  };
  nodeBinding: NodeBindingDiagnostic;
}

export interface AgentDoctorReport {
  checkedAt: string;
  bundledVersion: string;
  managedPluginsDir: string;
  runtime: ResolvedNodeRuntime;
  overallStatus: 'ready' | 'partial' | 'action_needed';
  agents: {
    antigravity: AntigravityDoctorStatus;
    codex: CodexDoctorStatus;
  };
}

export interface AgentSetupTargetOutcome {
  ok: boolean;
  message: string;
  installedDir?: string;
  stagedDir?: string;
  hotReloaded?: boolean;
  marketplaceRoot?: string;
  installedPath?: string | null;
  migratedFrom?: string | null;
}

export interface AgentSetupResult {
  ok: boolean;
  runtimeUsed: {
    executablePath: string | null;
    source: ResolvedNodeRuntime['source'];
    version: string | null;
  };
  results: {
    antigravity?: AgentSetupTargetOutcome;
    codex?: AgentSetupTargetOutcome;
  };
  doctor: AgentDoctorReport;
}

export interface AgentDoctorEnvironment {
  appDataDir?: string;
  assetsDir?: string;
  pluginsSourceDir?: string;
  pluginDataDir?: string;
  antigravityAppDataDir?: string;
  antigravityPluginsDir?: string;
  codexHomeDir?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  processExecPath?: string;
  processNodeVersion?: string;
  isElectron?: boolean;
  execCommand?: ExecCommandFn;
  resolveCodexCli?: (nodeExecutable?: string) => Promise<CodexCliCommand>;
  fetchImpl?: typeof fetch;
}

async function defaultExecCommand(
  file: string,
  args: string[],
  options: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<ExecCommandResult> {
  const { stdout, stderr } = await execFileAsync(file, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 12_000,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
}

function isRegularFile(path: string | null | undefined): path is string {
  if (!path) return false;
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function parseNodeMajor(rawVersion: string | null | undefined): { clean: string; major: number } | null {
  if (!rawVersion) return null;
  const trimmed = rawVersion.trim().replace(/^v/i, '');
  const match = trimmed.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  const major = Number(match[1]);
  if (!Number.isFinite(major)) return null;
  return { clean: trimmed, major };
}

export function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  const pa = parseNodeMajor(a);
  const pb = parseNodeMajor(b);
  if (!pa || !pb) return (a ?? '').localeCompare(b ?? '');
  const sa = pa.clean.split(/[-+]/)[0]!.split('.').map(Number);
  const sb = pb.clean.split(/[-+]/)[0]!.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const diff = (sa[i] ?? 0) - (sb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // A stable build supersedes its release candidates. Ignore build metadata.
  const prerelease = (v: string) => /^\d+\.\d+\.\d+-([^+]+)/.exec(v)?.[1]?.split('.') ?? [];
  const left = prerelease(pa.clean);
  const right = prerelease(pb.clean);
  if (!left.length || !right.length) return Number(!left.length) - Number(!right.length);
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i]!, y = right[i]!;
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx !== ny) return nx ? -1 : 1;
    if (nx && x.length !== y.length) return x.length - y.length;
    return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

function normalizeComparePath(rawPath: string, platform: NodeJS.Platform): string {
  const stripped = rawPath.replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '');
  const resolved = resolve(stripped);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function canonicalComparePath(rawPath: string, platform: NodeJS.Platform): Promise<string> {
  const stripped = rawPath.replace(/^\\\\\?\\/, '');
  try {
    const real = await realpath(stripped);
    return normalizeComparePath(real, platform);
  } catch {
    return normalizeComparePath(stripped, platform);
  }
}

function splitPathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const sep = platform === 'win32' ? ';' : delimiter;
  const raw = env.PATH ?? env.Path ?? '';
  const entries = raw
    .split(sep)
    .map((item) => item.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  if (platform !== 'win32') {
    for (const extra of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      if (!entries.includes(extra)) entries.push(extra);
    }
  }
  return entries;
}

export function renderAntigravityMcpConfig(nodeExecutable: string): string {
  return (
    JSON.stringify(
      {
        mcpServers: {
          'session-tree': {
            command: nodeExecutable,
            args: ['${PLUGIN_ROOT}/dist/mcp-server.mjs', '--data-dir=${PLUGIN_DATA}'],
          },
        },
      },
      null,
      2,
    ) + '\n'
  );
}

export function formatAntigravityHookCommand(
  nodeExecutable: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (nodeExecutable === 'node') return 'node ./dist/hook-cli.mjs';
  if (platform === 'win32') {
    // Antigravity runs Windows hooks via cmd /c in the plugin directory.
    // Because ./dist/hook-cli.mjs is unquoted, cmd /c preserves the leading executable quotes.
    return `"${nodeExecutable.replaceAll('"', '')}" ./dist/hook-cli.mjs`;
  }
  return `'${nodeExecutable.replaceAll("'", "'\\''")}' ./dist/hook-cli.mjs`;
}

export function renderAntigravityHooksConfig(
  nodeExecutable: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const command = formatAntigravityHookCommand(nodeExecutable, platform);
  return (
    JSON.stringify(
      {
        'session-tree-lifecycle': {
          SessionStart: [{ type: 'command', command, timeout: 10 }],
          PreInvocation: [{ type: 'command', command, timeout: 10 }],
        },
      },
      null,
      2,
    ) + '\n'
  );
}

export function renderCodexMcpConfig(nodeExecutable: string, runtimeRoot: string): string {
  return (
    JSON.stringify(
      {
        mcpServers: {
          'session-tree': {
            command: nodeExecutable,
            args: [join(runtimeRoot, 'dist', 'mcp-server.mjs')],
          },
        },
      },
      null,
      2,
    ) + '\n'
  );
}

export function formatCodexHookCommand(
  nodeExecutable: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (nodeExecutable === 'node') return 'node "${PLUGIN_ROOT}/dist/hook-cli.mjs"';
  if (platform === 'win32') {
    // Codex on Windows pipes JSON stdin into PowerShell: `[Console]::In.ReadLine() | <command>`.
    // A quoted executable path in a PowerShell pipeline requires the `&` call operator.
    return `& '${nodeExecutable.replaceAll("'", "''")}' "\${PLUGIN_ROOT}/dist/hook-cli.mjs"`;
  }
  return `'${nodeExecutable.replaceAll("'", "'\\''")}' "\${PLUGIN_ROOT}/dist/hook-cli.mjs"`;
}

export function renderCodexHooksConfig(
  nodeExecutable: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const command = formatCodexHookCommand(nodeExecutable, platform);
  return (
    JSON.stringify(
      {
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command, timeout: 10 }] }],
          UserPromptSubmit: [{ hooks: [{ type: 'command', command, timeout: 10 }] }],
        },
      },
      null,
      2,
    ) + '\n'
  );
}

export function extractNodeFromHookCommand(rawCommand: string | null | undefined): string | null {
  if (!rawCommand) return null;
  let rest = rawCommand.trim();
  if (!rest) return null;
  if (rest.startsWith('&')) rest = rest.slice(1).trim();
  if (rest.startsWith("'")) {
    let idx = 1;
    let out = '';
    while (idx < rest.length) {
      if (rest[idx] === "'" && rest[idx + 1] === "'") {
        out += "'";
        idx += 2;
        continue;
      }
      if (rest[idx] === "'" && rest.slice(idx, idx + 4) === "'\\''") {
        out += "'";
        idx += 4;
        continue;
      }
      if (rest[idx] === "'") return out || null;
      out += rest[idx];
      idx += 1;
    }
    return out || null;
  }
  if (rest.startsWith('"')) {
    const end = rest.indexOf('"', 1);
    return end > 1 ? rest.slice(1, end) : null;
  }
  return rest.split(/\s+/)[0] || null;
}

export function resolvePluginsSourceDir(assetsDir?: string, explicitDir?: string): string {
  if (explicitDir && existsSync(join(explicitDir, 'antigravity', 'plugin.json'))) {
    return resolve(explicitDir);
  }
  const candidates = [
    assetsDir ? join(assetsDir, 'plugins') : null,
    assetsDir ? resolve(assetsDir, '../../plugins') : null,
    assetsDir ? resolve(assetsDir, '../../../../plugins') : null,
    resolve(process.cwd(), 'plugins'),
  ].filter((item): item is string => Boolean(item));
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'antigravity', 'plugin.json'))) {
      return candidate;
    }
  }
  return candidates[0] ?? resolve(process.cwd(), 'plugins');
}

async function probeNodeBinary(
  candidatePath: string,
  execCommand: ExecCommandFn,
  env: NodeJS.ProcessEnv,
  processExecPath: string,
  processNodeVersion: string,
  isElectron: boolean,
  platform: NodeJS.Platform,
): Promise<{ clean: string; major: number } | null> {
  if (!isRegularFile(candidatePath)) return null;
  if (
    !isElectron &&
    normalizeComparePath(candidatePath, platform) === normalizeComparePath(processExecPath, platform)
  ) {
    return parseNodeMajor(processNodeVersion);
  }
  try {
    const { stdout } = await execCommand(candidatePath, ['-p', 'process.versions.node'], {
      timeout: 3500,
      env,
    });
    return parseNodeMajor(stdout);
  } catch {
    return null;
  }
}

export async function resolveNodeRuntime(opts: AgentDoctorEnvironment = {}): Promise<ResolvedNodeRuntime> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const appDataDir = opts.appDataDir ?? resolveSessionTreeAppDataDir({ env, platform, home });
  const execCommand = opts.execCommand ?? defaultExecCommand;
  const processExecPath = opts.processExecPath ?? process.execPath;
  const processNodeVersion = opts.processNodeVersion ?? process.versions.node;
  const isElectron = opts.isElectron ?? Boolean(process.versions.electron);

  const expectedBundled = resolveBundledNodePath(appDataDir, platform);
  const normalizedBundled = expectedBundled ? normalizeComparePath(expectedBundled, platform) : null;
  const binaryName = platform === 'win32' ? 'node.exe' : 'node';

  let systemFoundPath: string | null = null;
  let systemVersion: { clean: string; major: number } | null = null;

  for (const dir of splitPathEntries(env, platform)) {
    const candidate = join(dir, binaryName);
    if (!isRegularFile(candidate)) continue;
    if (normalizedBundled && normalizeComparePath(candidate, platform) === normalizedBundled) {
      continue;
    }
    const parsed = await probeNodeBinary(
      candidate,
      execCommand,
      env,
      processExecPath,
      processNodeVersion,
      isElectron,
      platform,
    );
    if (!parsed) continue;
    if (!systemFoundPath) {
      systemFoundPath = candidate;
      systemVersion = parsed;
    }
    if (parsed.major >= MIN_NODE_MAJOR) {
      systemFoundPath = candidate;
      systemVersion = parsed;
      break;
    }
  }

  const systemSupported = Boolean(systemVersion && systemVersion.major >= MIN_NODE_MAJOR);
  const bundledExists = Boolean(expectedBundled && isRegularFile(expectedBundled));
  const bundledVersion =
    bundledExists && expectedBundled
      ? await probeNodeBinary(
          expectedBundled,
          execCommand,
          env,
          processExecPath,
          processNodeVersion,
          isElectron,
          platform,
        )
      : null;
  const bundledSupported = Boolean(bundledVersion && bundledVersion.major >= MIN_NODE_MAJOR);

  const systemNode = {
    found: Boolean(systemFoundPath && systemVersion),
    path: systemFoundPath,
    version: systemVersion?.clean ?? null,
    major: systemVersion?.major ?? null,
    supported: systemSupported,
  };

  const bundledNode = {
    supportedPlatform: platform === 'win32',
    expectedPath: expectedBundled,
    exists: bundledExists,
    version: bundledVersion?.clean ?? null,
    major: bundledVersion?.major ?? null,
    supported: bundledSupported,
  };

  if (systemSupported && systemFoundPath && systemVersion) {
    return {
      available: true,
      executablePath: systemFoundPath,
      source: 'system',
      version: systemVersion.clean,
      major: systemVersion.major,
      systemNode,
      bundledNode,
      detail: `已优先采用系统 Node.js v${systemVersion.clean}（${systemFoundPath}）`,
    };
  }

  if (bundledSupported && expectedBundled && bundledVersion) {
    const fallbackReason = systemNode.found
      ? `系统 Node.js v${systemNode.version} 低于 v20`
      : '未安装系统 Node.js';
    return {
      available: true,
      executablePath: expectedBundled,
      source: 'bundled',
      version: bundledVersion.clean,
      major: bundledVersion.major,
      systemNode,
      bundledNode,
      detail: `${fallbackReason}，自动使用内置私有运行时 v${bundledVersion.clean}（${expectedBundled}）`,
    };
  }

  if (!isElectron && isRegularFile(processExecPath)) {
    const currentParsed = parseNodeMajor(processNodeVersion);
    if (currentParsed && currentParsed.major >= MIN_NODE_MAJOR) {
      return {
        available: true,
        executablePath: processExecPath,
        source: 'process',
        version: currentParsed.clean,
        major: currentParsed.major,
        systemNode,
        bundledNode,
        detail: `使用当前服务 Node.js 运行时 v${currentParsed.clean}（${processExecPath}）`,
      };
    }
  }

  return {
    available: false,
    executablePath: null,
    source: 'none',
    version: null,
    major: null,
    systemNode,
    bundledNode,
    detail:
      platform === 'win32'
        ? '未检测到系统 Node.js 20+，且未找到内置 node.exe。请通过 SessionTree Windows 安装包重新安装或安装 Node.js 20+。'
        : '未检测到 Node.js 20 或更高版本。请先安装 Node.js 20+ 后重试。',
  };
}

async function validateConfiguredNode(
  configured: string | null,
  runtime: ResolvedNodeRuntime,
  opts: {
    execCommand: ExecCommandFn;
    env: NodeJS.ProcessEnv;
    processExecPath: string;
    processNodeVersion: string;
    isElectron: boolean;
    platform: NodeJS.Platform;
  },
): Promise<{ valid: boolean; reason?: string }> {
  if (!configured) return { valid: false, reason: '未配置 Node 可执行路径' };
  if (configured === 'node' || configured === 'node.exe') {
    if (runtime.systemNode.supported) return { valid: true };
    return {
      valid: false,
      reason: runtime.systemNode.found
        ? `配置依赖系统 node，但系统版本为 v${runtime.systemNode.version}（需 >= 20）`
        : '配置依赖系统 node，但本机未安装系统 Node.js',
    };
  }
  if (!isAbsolute(configured)) {
    return { valid: false, reason: `Node 路径不是绝对路径（${configured}）` };
  }
  if (!isRegularFile(configured)) {
    return { valid: false, reason: `绑定的 Node 文件不存在（${configured}）` };
  }
  const norm = normalizeComparePath(configured, opts.platform);
  if (runtime.systemNode.path && norm === normalizeComparePath(runtime.systemNode.path, opts.platform)) {
    return runtime.systemNode.supported
      ? { valid: true }
      : { valid: false, reason: `绑定的 Node 版本过低（v${runtime.systemNode.version}）` };
  }
  if (
    runtime.bundledNode.expectedPath &&
    norm === normalizeComparePath(runtime.bundledNode.expectedPath, opts.platform)
  ) {
    return runtime.bundledNode.supported
      ? { valid: true }
      : { valid: false, reason: '内置 node.exe 版本异常' };
  }
  const probed = await probeNodeBinary(
    configured,
    opts.execCommand,
    opts.env,
    opts.processExecPath,
    opts.processNodeVersion,
    opts.isElectron,
    opts.platform,
  );
  if (!probed || probed.major < MIN_NODE_MAJOR) {
    return { valid: false, reason: `绑定的 Node 无法运行或版本低于 20（${configured}）` };
  }
  return { valid: true };
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function resolveBundledVersion(pluginsSourceDir: string): Promise<string> {
  const agy = await readJsonSafe<{ version?: string }>(join(pluginsSourceDir, 'antigravity', 'plugin.json'));
  if (agy?.version) return agy.version;
  const codex = await readJsonSafe<{ version?: string }>(
    join(pluginsSourceDir, 'codex', '.codex-plugin', 'plugin.json'),
  );
  return codex?.version ?? '1.0.0';
}

async function resolvePosixCodex(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<CodexCliCommand> {
  const configured = env.SESSION_TREE_CODEX_PATH?.trim();
  if (configured) {
    if (!isAbsolute(configured) || !isRegularFile(configured)) {
      throw new Error('SESSION_TREE_CODEX_PATH 应指向本机 codex 可执行文件的绝对路径。');
    }
    return { file: configured, args: [] };
  }
  for (const dir of splitPathEntries(env, platform)) {
    const candidate = join(dir, 'codex');
    if (isRegularFile(candidate)) return { file: candidate, args: [] };
  }
  if (platform === 'darwin') {
    const appCli = '/Applications/Codex.app/Contents/Resources/codex';
    if (isRegularFile(appCli)) return { file: appCli, args: [] };
  }
  throw new Error('找不到 Codex CLI。请先安装 Codex 桌面端或 CLI。');
}

async function locateCodexCli(
  opts: AgentDoctorEnvironment,
  nodeExecutable?: string | null,
): Promise<CodexCliCommand> {
  if (opts.resolveCodexCli) return opts.resolveCodexCli(nodeExecutable ?? undefined);
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  if (platform === 'win32') {
    return resolveWindowsCodex(env, undefined, undefined, nodeExecutable ?? process.execPath);
  }
  return resolvePosixCodex(env, platform);
}

async function diagnoseAntigravity(
  opts: AgentDoctorEnvironment,
  runtime: ResolvedNodeRuntime,
  bundledVersion: string,
): Promise<AntigravityDoctorStatus> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const execCommand = opts.execCommand ?? defaultExecCommand;
  const processExecPath = opts.processExecPath ?? process.execPath;
  const processNodeVersion = opts.processNodeVersion ?? process.versions.node;
  const isElectron = opts.isElectron ?? Boolean(process.versions.electron);

  const clientDir =
    opts.antigravityAppDataDir ??
    env.ANTIGRAVITY_APP_DATA_DIR?.trim() ??
    join(home, '.gemini', 'antigravity');
  const pluginsRoot =
    opts.antigravityPluginsDir ??
    env.SESSION_TREE_PLUGINS_DIR?.trim() ??
    join(home, '.gemini', 'config', 'plugins');
  const pluginDir = join(pluginsRoot, 'session-tree');
  const clientDetected = existsSync(clientDir) || existsSync(pluginDir);

  const installed = existsSync(pluginDir);
  const missingFiles: string[] = [];
  if (installed) {
    for (const rel of ANTIGRAVITY_REQUIRED_FILES) {
      if (!existsSync(join(pluginDir, rel))) missingFiles.push(rel);
    }
  }
  const filesComplete = installed && missingFiles.length === 0;
  const manifest = installed
    ? await readJsonSafe<{ version?: string }>(join(pluginDir, 'plugin.json'))
    : null;
  const installedVersion = manifest?.version ?? null;
  const upToDate = Boolean(installedVersion && compareSemver(installedVersion, bundledVersion) >= 0);

  let mcpCommand: string | null = null;
  let hookCommand: string | null = null;
  let nodeValid = false;
  let usesBareNode = false;
  let nodeDetail = '插件尚未安装';

  if (installed) {
    const mcpJson = await readJsonSafe<{ mcpServers?: Record<string, { command?: string }> }>(
      join(pluginDir, 'mcp_config.json'),
    );
    mcpCommand = mcpJson?.mcpServers?.['session-tree']?.command ?? null;

    const hooksJson = await readJsonSafe<{
      'session-tree-lifecycle'?: {
        SessionStart?: Array<{ command?: string }>;
        PreInvocation?: Array<{ command?: string }>;
      };
    }>(join(pluginDir, 'hooks.json'));
    const startCmd = extractNodeFromHookCommand(
      hooksJson?.['session-tree-lifecycle']?.SessionStart?.[0]?.command,
    );
    const preCmd = extractNodeFromHookCommand(
      hooksJson?.['session-tree-lifecycle']?.PreInvocation?.[0]?.command,
    );
    hookCommand = startCmd;

    usesBareNode = [mcpCommand, startCmd, preCmd].some((c) => c === 'node' || c === 'node.exe');
    const checkCtx = { execCommand, env, processExecPath, processNodeVersion, isElectron, platform };
    const mcpCheck = await validateConfiguredNode(mcpCommand, runtime, checkCtx);
    const startCheck = await validateConfiguredNode(startCmd, runtime, checkCtx);
    const preCheck = await validateConfiguredNode(preCmd, runtime, checkCtx);

    if (!mcpCheck.valid) {
      nodeDetail = `MCP 配置异常：${mcpCheck.reason}`;
    } else if (!startCheck.valid || !preCheck.valid) {
      nodeDetail = `Hook 配置异常：${startCheck.reason || preCheck.reason}`;
    } else {
      nodeValid = true;
      nodeDetail = usesBareNode
        ? `使用系统 PATH node（v${runtime.systemNode.version}）`
        : `已绑定 ${mcpCommand}`;
    }
  }

  const endpoint = resolveAntigravityEndpoint({
    pluginDataDir: opts.pluginDataDir ?? join(clientDir, 'plugin_data', 'session-tree'),
    env,
  });

  let connection: AntigravityDoctorStatus['connection'];
  if (!endpoint) {
    connection = {
      connected: false,
      state: 'unconfigured',
      lsAddress: null,
      detail: '尚未建立会话连接（启动 Antigravity 并打开侧栏或任意对话后自动连接）',
    };
  } else {
    try {
      const client = new AntigravityConversationClient({
        lsAddress: endpoint.lsAddress,
        csrfToken: endpoint.csrfToken,
        fetchImpl: opts.fetchImpl ?? fetch,
        timeoutMs: 1500,
      });
      await client.listConversations({ pageSize: 1 });
      connection = {
        connected: true,
        state: 'connected',
        lsAddress: endpoint.lsAddress,
        detail: `本地服务实时在线（${endpoint.lsAddress}）`,
      };
    } catch {
      connection = {
        connected: false,
        state: 'stale',
        lsAddress: endpoint.lsAddress,
        detail: '客户端当前未运行或会话端点待刷新（启动 Antigravity 后自动重连）',
      };
    }
  }

  if (!installed) {
    return {
      agent: 'antigravity',
      status: 'action_needed',
      actionLabel: '一键安装',
      summary: clientDetected
        ? '检测到 Antigravity 客户端，尚未安装 SessionTree 插件'
        : '尚未安装 Antigravity 插件（如已安装客户端可一键写入配置）',
      clientDetected,
      clientDir,
      pluginDir,
      installed,
      installedVersion,
      bundledVersion,
      upToDate,
      filesComplete,
      missingFiles,
      nodeBinding: { valid: false, mcpCommand, hookCommand, usesBareNode, detail: nodeDetail },
      connection,
    };
  }

  if (!filesComplete || !nodeValid) {
    return {
      agent: 'antigravity',
      status: 'action_needed',
      actionLabel: '一键修复',
      summary: !filesComplete
        ? `插件缺失 ${missingFiles.length} 个关键文件，请执行一键修复`
        : `插件运行时绑定需修复（${nodeDetail}）`,
      clientDetected,
      clientDir,
      pluginDir,
      installed,
      installedVersion,
      bundledVersion,
      upToDate,
      filesComplete,
      missingFiles,
      nodeBinding: { valid: nodeValid, mcpCommand, hookCommand, usesBareNode, detail: nodeDetail },
      connection,
    };
  }

  if (!upToDate) {
    return {
      agent: 'antigravity',
      status: 'action_needed',
      actionLabel: '一键升级',
      summary: `可从 v${installedVersion} 升级至 v${bundledVersion}`,
      clientDetected,
      clientDir,
      pluginDir,
      installed,
      installedVersion,
      bundledVersion,
      upToDate,
      filesComplete,
      missingFiles,
      nodeBinding: { valid: nodeValid, mcpCommand, hookCommand, usesBareNode, detail: nodeDetail },
      connection,
    };
  }

  if (connection.connected) {
    return {
      agent: 'antigravity',
      status: 'ready',
      actionLabel: null,
      summary: `插件 v${installedVersion} 已就绪，本地服务在线`,
      clientDetected,
      clientDir,
      pluginDir,
      installed,
      installedVersion,
      bundledVersion,
      upToDate,
      filesComplete,
      missingFiles,
      nodeBinding: { valid: nodeValid, mcpCommand, hookCommand, usesBareNode, detail: nodeDetail },
      connection,
    };
  }

  return {
    agent: 'antigravity',
    status: 'offline',
    actionLabel: null,
    summary: `插件 v${installedVersion} 配置正常（启动 Antigravity 后即可直接原生分叉）`,
    clientDetected,
    clientDir,
    pluginDir,
    installed,
    installedVersion,
    bundledVersion,
    upToDate,
    filesComplete,
    missingFiles,
    nodeBinding: { valid: nodeValid, mcpCommand, hookCommand, usesBareNode, detail: nodeDetail },
    connection,
  };
}

async function resolveCodexInstalledPath(
  codexHome: string,
  version: string | null,
): Promise<string | null> {
  const base = join(codexHome, 'plugins', 'cache', CODEX_MARKETPLACE_NAME, 'session-tree');
  if (version && existsSync(join(base, version))) {
    return join(base, version);
  }
  if (!existsSync(base)) return null;
  try {
    const entries = await readdir(base, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    if (!dirs.length) return null;
    dirs.sort((a, b) => compareSemver(b, a));
    return join(base, dirs[0]!);
  } catch {
    return null;
  }
}

async function diagnoseCodex(
  opts: AgentDoctorEnvironment,
  runtime: ResolvedNodeRuntime,
  bundledVersion: string,
  managedPluginsDir: string,
): Promise<CodexDoctorStatus> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const execCommand = opts.execCommand ?? defaultExecCommand;
  const processExecPath = opts.processExecPath ?? process.execPath;
  const processNodeVersion = opts.processNodeVersion ?? process.versions.node;
  const isElectron = opts.isElectron ?? Boolean(process.versions.electron);
  const codexHome = opts.codexHomeDir ?? env.CODEX_HOME?.trim() ?? join(home, '.codex');

  let cliCmd: CodexCliCommand | null = null;
  let cliDetail = '';
  try {
    cliCmd = await locateCodexCli(opts, runtime.executablePath);
  } catch (err) {
    cliDetail = err instanceof Error ? err.message : '未检测到 Codex CLI';
  }

  if (!cliCmd) {
    return {
      agent: 'codex',
      status: 'action_needed',
      actionLabel: null,
      canMigrateMarketplace: false,
      summary: '未检测到本机 Codex 桌面端或 CLI',
      cli: { found: false, executable: null, version: null, detail: cliDetail },
      auth: { state: 'unknown', detail: '需先安装 Codex 客户端' },
      marketplace: {
        state: 'not_registered',
        name: CODEX_MARKETPLACE_NAME,
        registeredRoot: null,
        managedRoot: managedPluginsDir,
        detail: '尚未检测',
      },
      plugin: {
        installed: false,
        enabled: false,
        installedVersion: null,
        bundledVersion,
        upToDate: false,
        installedPath: null,
        filesComplete: false,
        missingFiles: [],
      },
      nodeBinding: {
        valid: false,
        mcpCommand: null,
        hookCommand: null,
        usesBareNode: false,
        detail: '需先安装 Codex 客户端',
      },
    };
  }

  const cliDisplay = cliCmd.args.length ? `${cliCmd.file} ${cliCmd.args[0]}` : cliCmd.file;
  let cliVersion: string | null = null;
  try {
    const { stdout } = await execCommand(cliCmd.file, [...cliCmd.args, '--version'], {
      timeout: 5000,
      env,
    });
    cliVersion = stdout.trim() || null;
  } catch {
    // non-fatal if --version fails
  }

  // Check Codex login status
  let auth: CodexDoctorStatus['auth'] = { state: 'unknown', detail: '登录状态未知' };
  try {
    const { stdout, stderr } = await execCommand(cliCmd.file, [...cliCmd.args, 'login', 'status'], {
      timeout: 5000,
      env,
    });
    const combined = `${stdout}\n${stderr}`.trim();
    if (/not logged in|unauthenticated|logged out/i.test(combined)) {
      auth = { state: 'logged_out', detail: combined || '尚未登录 Codex' };
    } else {
      auth = { state: 'logged_in', detail: combined || '已登录 Codex' };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not logged in|unauthenticated|login/i.test(msg)) {
      auth = { state: 'logged_out', detail: '尚未登录 Codex，请打开 Codex 桌面端完成登录' };
    } else if (existsSync(join(codexHome, 'auth.json'))) {
      auth = { state: 'logged_in', detail: '检测到本地 Codex 登录凭据' };
    }
  }

  // Check marketplace list
  let marketplace: CodexDoctorStatus['marketplace'] = {
    state: 'not_registered',
    name: CODEX_MARKETPLACE_NAME,
    registeredRoot: null,
    managedRoot: managedPluginsDir,
    detail: '尚未注册本地插件源',
  };

  try {
    const { stdout } = await execCommand(
      cliCmd.file,
      [...cliCmd.args, 'plugin', 'marketplace', 'list', '--json'],
      { timeout: 8000, env },
    );
    const parsed = JSON.parse(stdout) as { marketplaces?: Array<{ name?: string; root?: string }> };
    const found = parsed.marketplaces?.find((m) => m.name === CODEX_MARKETPLACE_NAME);
    if (found?.root) {
      const cleanRoot = found.root.replace(/^\\\\\?\\/, '');
      if (!existsSync(cleanRoot)) {
        marketplace = {
          state: 'broken',
          name: CODEX_MARKETPLACE_NAME,
          registeredRoot: cleanRoot,
          managedRoot: managedPluginsDir,
          detail: `原插件源目录已丢失（${cleanRoot}），需迁移至持久应用目录`,
        };
      } else {
        const regNorm = await canonicalComparePath(cleanRoot, platform);
        const manNorm = await canonicalComparePath(managedPluginsDir, platform);
        if (regNorm === manNorm) {
          marketplace = {
            state: 'managed',
            name: CODEX_MARKETPLACE_NAME,
            registeredRoot: cleanRoot,
            managedRoot: managedPluginsDir,
            detail: `已托管于持久应用目录（${cleanRoot}）`,
          };
        } else {
          marketplace = {
            state: 'external',
            name: CODEX_MARKETPLACE_NAME,
            registeredRoot: cleanRoot,
            managedRoot: managedPluginsDir,
            detail: `当前注册在外部目录（${cleanRoot}），可按需迁移至持久应用目录`,
          };
        }
      }
    }
  } catch (err) {
    marketplace = {
      state: 'not_registered',
      name: CODEX_MARKETPLACE_NAME,
      registeredRoot: null,
      managedRoot: managedPluginsDir,
      detail: `读取插件源失败：${err instanceof Error ? err.message.slice(0, 120) : '未知错误'}`,
    };
  }

  let pluginInstalled = false;
  let pluginEnabled = false;
  let installedVersion: string | null = null;
  if (marketplace.state !== 'not_registered') {
    try {
      const { stdout } = await execCommand(
        cliCmd.file,
        [...cliCmd.args, 'plugin', 'list', '--marketplace', CODEX_MARKETPLACE_NAME, '--json'],
        { timeout: 8000, env },
      );
      const parsed = JSON.parse(stdout) as {
        installed?: Array<{
          pluginId?: string;
          installed?: boolean;
          enabled?: boolean;
          version?: string;
        }>;
      };
      const entry = parsed.installed?.find((item) => item.pluginId === CODEX_PLUGIN_ID);
      if (entry) {
        pluginInstalled = entry.installed !== false;
        pluginEnabled = Boolean(entry.enabled);
        installedVersion = entry.version ?? null;
      }
    } catch {
      // ignore if marketplace is broken and cannot be listed
    }
  }

  const installedPath = pluginInstalled
    ? await resolveCodexInstalledPath(codexHome, installedVersion)
    : null;
  const missingFiles: string[] = [];
  if (installedPath) {
    for (const rel of CODEX_REQUIRED_FILES) {
      if (!existsSync(join(installedPath, rel))) missingFiles.push(rel);
    }
    if (!installedVersion) {
      const manifest = await readJsonSafe<{ version?: string }>(
        join(installedPath, '.codex-plugin', 'plugin.json'),
      );
      installedVersion = manifest?.version ?? null;
    }
  }
  const filesComplete = Boolean(installedPath && missingFiles.length === 0);
  const upToDate = Boolean(installedVersion && compareSemver(installedVersion, bundledVersion) >= 0);

  let mcpCommand: string | null = null;
  let hookCommand: string | null = null;
  let usesBareNode = false;
  let nodeValid = false;
  let nodeDetail = '插件尚未安装';

  if (installedPath) {
    const mcpJson = await readJsonSafe<{
      mcpServers?: Record<string, { command?: string; args?: string[] }>;
    }>(join(installedPath, '.mcp.json'));
    const serverCfg = mcpJson?.mcpServers?.['session-tree'];
    mcpCommand = serverCfg?.command ?? null;
    const mcpScriptArg = serverCfg?.args?.[0] ?? null;

    const hooksJson = await readJsonSafe<{
      hooks?: {
        SessionStart?: Array<{ hooks?: Array<{ command?: string }> }>;
        UserPromptSubmit?: Array<{ hooks?: Array<{ command?: string }> }>;
      };
    }>(join(installedPath, 'hooks', 'hooks.json'));
    const startRaw = hooksJson?.hooks?.SessionStart?.[0]?.hooks?.[0]?.command;
    const submitRaw = hooksJson?.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]?.command;
    const startCmd = extractNodeFromHookCommand(startRaw);
    const submitCmd = extractNodeFromHookCommand(submitRaw);
    hookCommand = startCmd;

    usesBareNode = [mcpCommand, startCmd, submitCmd].some((c) => c === 'node' || c === 'node.exe');
    const checkCtx = { execCommand, env, processExecPath, processNodeVersion, isElectron, platform };
    const mcpCheck = await validateConfiguredNode(mcpCommand, runtime, checkCtx);
    const startCheck = await validateConfiguredNode(startCmd, runtime, checkCtx);
    const submitCheck = await validateConfiguredNode(submitCmd, runtime, checkCtx);
    const windowsPipeUnsafe =
      platform === 'win32' &&
      [startRaw, submitRaw].some((raw) => Boolean(raw && /^["']/.test(raw.trim())));

    if (!mcpCheck.valid) {
      nodeDetail = `MCP 运行时异常：${mcpCheck.reason}`;
    } else if (!mcpScriptArg || !existsSync(mcpScriptArg)) {
      nodeDetail = `MCP 入口脚本不存在（${mcpScriptArg ?? '未配置'}）`;
    } else if (!startCheck.valid || !submitCheck.valid) {
      nodeDetail = `Hook 运行时异常：${startCheck.reason || submitCheck.reason}`;
    } else if (windowsPipeUnsafe) {
      nodeDetail = 'Windows PowerShell Hook 命令缺少 & 调用符，需一键修复';
    } else {
      nodeValid = true;
      nodeDetail = usesBareNode
        ? `MCP 绑定 ${mcpCommand}；Hook 使用系统 node（v${runtime.systemNode.version}）`
        : `已绑定 ${mcpCommand}`;
    }
  }

  const canMigrateMarketplace = marketplace.state === 'external';
  const pluginHealthy =
    marketplace.state !== 'not_registered' &&
    marketplace.state !== 'broken' &&
    pluginInstalled &&
    pluginEnabled &&
    filesComplete &&
    nodeValid &&
    upToDate;

  let actionLabel: string | null = null;
  if (marketplace.state === 'broken') {
    actionLabel = '一键修复';
  } else if (!pluginInstalled || marketplace.state === 'not_registered') {
    actionLabel = '一键安装';
  } else if (!pluginEnabled || !filesComplete || !nodeValid) {
    actionLabel = '一键修复';
  } else if (!upToDate) {
    actionLabel = '一键升级';
  }

  let summary = '';
  if (actionLabel === '一键安装') {
    summary = '已检测到 Codex CLI，尚未安装 SessionTree 插件';
  } else if (marketplace.state === 'broken') {
    summary = '原 Codex 本地插件源目录已失效，请点击一键修复迁移至持久目录';
  } else if (!pluginEnabled) {
    summary = 'SessionTree 插件尚未启用，请点击一键修复';
  } else if (!filesComplete || !nodeValid) {
    summary = `插件配置需修复（${!filesComplete ? `缺失 ${missingFiles.length} 个文件` : nodeDetail}）`;
  } else if (!upToDate) {
    summary = `可从 v${installedVersion} 升级至 v${bundledVersion}`;
  } else if (auth.state === 'logged_out') {
    summary = `插件 v${installedVersion} 已安装，但 Codex 尚未登录（请打开 Codex 登录账号）`;
  } else {
    summary = `插件 v${installedVersion} 已启用且登录正常`;
  }

  return {
    agent: 'codex',
    status: pluginHealthy && auth.state !== 'logged_out' ? 'ready' : 'action_needed',
    actionLabel,
    canMigrateMarketplace,
    summary,
    cli: {
      found: true,
      executable: cliDisplay,
      version: cliVersion,
      detail: cliVersion ? `${cliVersion}（${cliDisplay}）` : cliDisplay,
    },
    auth,
    marketplace,
    plugin: {
      installed: pluginInstalled,
      enabled: pluginEnabled,
      installedVersion,
      bundledVersion,
      upToDate,
      installedPath,
      filesComplete,
      missingFiles,
    },
    nodeBinding: {
      valid: nodeValid,
      mcpCommand,
      hookCommand,
      usesBareNode,
      detail: nodeDetail,
    },
  };
}

export async function runAgentDoctor(opts: AgentDoctorEnvironment = {}): Promise<AgentDoctorReport> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const appDataDir = opts.appDataDir ?? resolveSessionTreeAppDataDir({ env, platform, home });
  const managedPluginsDir = resolveManagedPluginsDir(appDataDir);
  const pluginsSourceDir = resolvePluginsSourceDir(opts.assetsDir, opts.pluginsSourceDir);

  const [runtime, bundledVersion] = await Promise.all([
    resolveNodeRuntime({ ...opts, appDataDir }),
    resolveBundledVersion(pluginsSourceDir),
  ]);

  const [antigravity, codex] = await Promise.all([
    diagnoseAntigravity({ ...opts, appDataDir }, runtime, bundledVersion),
    diagnoseCodex({ ...opts, appDataDir }, runtime, bundledVersion, managedPluginsDir),
  ]);

  const agyOk = antigravity.status === 'ready' || antigravity.status === 'offline';
  const codexOk = codex.status === 'ready';
  const overallStatus: AgentDoctorReport['overallStatus'] =
    runtime.available && agyOk && codexOk
      ? 'ready'
      : runtime.available && (agyOk || codexOk)
        ? 'partial'
        : 'action_needed';

  return {
    checkedAt: new Date().toISOString(),
    bundledVersion,
    managedPluginsDir,
    runtime,
    overallStatus,
    agents: { antigravity, codex },
  };
}

async function hotReloadAntigravityMcp(
  opts: AgentDoctorEnvironment,
  clientDir: string,
): Promise<boolean> {
  const endpoint = resolveAntigravityEndpoint({
    pluginDataDir: opts.pluginDataDir ?? join(clientDir, 'plugin_data', 'session-tree'),
    env: opts.env ?? process.env,
  });
  if (!endpoint) return false;
  const fetchFn = opts.fetchImpl ?? fetch;
  const cleanHost = endpoint.lsAddress.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  try {
    const res = await fetchFn(
      `http://${cleanHost}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': endpoint.csrfToken,
        },
        body: JSON.stringify({ serverName: 'session-tree_session-tree' }),
        signal: AbortSignal.timeout(4000),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

async function setupAntigravityTarget(
  opts: AgentDoctorEnvironment,
  nodeExecutable: string,
  pluginsSourceDir: string,
  managedPluginsDir: string,
): Promise<AgentSetupTargetOutcome> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const sourceAgy = join(pluginsSourceDir, 'antigravity');
  if (!existsSync(join(sourceAgy, 'dist', 'mcp-server.mjs'))) {
    return {
      ok: false,
      message: `未找到随包 Antigravity 插件构建产物（${sourceAgy}）。`,
    };
  }

  const stagedDir = join(managedPluginsDir, 'antigravity');
  await mkdir(stagedDir, { recursive: true });
  await cp(sourceAgy, stagedDir, { recursive: true, force: true });

  const mcpContent = renderAntigravityMcpConfig(nodeExecutable);
  const hooksContent = renderAntigravityHooksConfig(nodeExecutable, platform);
  await writeFile(join(stagedDir, 'mcp_config.json'), mcpContent, 'utf8');
  await writeFile(join(stagedDir, 'hooks.json'), hooksContent, 'utf8');

  const pluginsRoot =
    opts.antigravityPluginsDir ??
    env.SESSION_TREE_PLUGINS_DIR?.trim() ??
    join(home, '.gemini', 'config', 'plugins');
  const targetDir = join(pluginsRoot, 'session-tree');
  await mkdir(targetDir, { recursive: true });
  // Copy in-place with force:true so active MCP/Sidecar working directory handles on Windows stay intact.
  await cp(stagedDir, targetDir, { recursive: true, force: true });

  const clientDir =
    opts.antigravityAppDataDir ??
    env.ANTIGRAVITY_APP_DATA_DIR?.trim() ??
    join(home, '.gemini', 'antigravity');
  const hotReloaded = await hotReloadAntigravityMcp(opts, clientDir);

  return {
    ok: true,
    installedDir: targetDir,
    stagedDir,
    hotReloaded,
    message: hotReloaded
      ? 'Antigravity 插件已安装并完成在线热刷新（MCP 与侧栏已同步最新配置）。'
      : 'Antigravity 插件已写入并绑定 Node 运行时；启动或重启 Antigravity 后即刻生效。',
  };
}

async function setupCodexTarget(
  opts: AgentDoctorEnvironment,
  nodeExecutable: string,
  pluginsSourceDir: string,
  managedPluginsDir: string,
  migrateMarketplace: boolean,
): Promise<AgentSetupTargetOutcome> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const execCommand = opts.execCommand ?? defaultExecCommand;

  const sourceCodex = join(pluginsSourceDir, 'codex');
  const sourceMarketplace = join(pluginsSourceDir, '.agents', 'plugins', 'marketplace.json');
  if (!existsSync(join(sourceCodex, 'dist', 'mcp-server.mjs')) || !existsSync(sourceMarketplace)) {
    return {
      ok: false,
      message: `未找到随包 Codex 插件构建产物（${sourceCodex}）。`,
    };
  }

  let cliCmd: CodexCliCommand;
  try {
    cliCmd = await locateCodexCli(opts, nodeExecutable);
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : '未检测到本机 Codex CLI，请先安装 Codex 客户端。',
    };
  }

  // 1. Stage persistent marketplace & Codex plugin files under <appDataDir>/plugins
  const stagedCodexDir = join(managedPluginsDir, 'codex');
  const stagedMarketplaceManifest = join(managedPluginsDir, '.agents', 'plugins', 'marketplace.json');
  await mkdir(dirname(stagedMarketplaceManifest), { recursive: true });
  await rm(stagedCodexDir, { recursive: true, force: true });
  await mkdir(stagedCodexDir, { recursive: true });
  await cp(sourceMarketplace, stagedMarketplaceManifest, { force: true });
  await cp(sourceCodex, stagedCodexDir, { recursive: true, force: true });

  // Write initial .mcp.json and hooks/hooks.json bound to the resolved Node executable
  await writeFile(
    join(stagedCodexDir, 'hooks', 'hooks.json'),
    renderCodexHooksConfig(nodeExecutable, platform),
    'utf8',
  );
  await writeFile(
    join(stagedCodexDir, '.mcp.json'),
    renderCodexMcpConfig(nodeExecutable, stagedCodexDir),
    'utf8',
  );

  for (const rel of CODEX_REQUIRED_FILES) {
    if (!existsSync(join(stagedCodexDir, rel))) {
      return { ok: false, message: `持久插件源缺少必要文件：${rel}` };
    }
  }

  const runCodexJson = async <T>(args: string[]): Promise<T> => {
    const { stdout } = await execCommand(cliCmd.file, [...cliCmd.args, ...args], {
      cwd: managedPluginsDir,
      timeout: 20_000,
      env,
    });
    return JSON.parse(stdout) as T;
  };

  // 2. Reconcile marketplace registration
  let migratedFrom: string | null = null;
  const listed = await runCodexJson<{ marketplaces?: Array<{ name?: string; root?: string }> }>([
    'plugin',
    'marketplace',
    'list',
    '--json',
  ]);
  const existing = listed.marketplaces?.find((m) => m.name === CODEX_MARKETPLACE_NAME);
  if (existing?.root) {
    const cleanExisting = existing.root.replace(/^\\\\\?\\/, '');
    const existingExists = existsSync(cleanExisting);
    const sameRoot =
      existingExists &&
      (await canonicalComparePath(cleanExisting, platform)) ===
        (await canonicalComparePath(managedPluginsDir, platform));

    if (!sameRoot) {
      if (!migrateMarketplace && existingExists) {
        return {
          ok: false,
          marketplaceRoot: cleanExisting,
          message: `Codex 插件源当前指向外部目录（${cleanExisting}）。如需迁移到持久应用目录，请确认执行插件源迁移。`,
        };
      }
      migratedFrom = cleanExisting;
      await execCommand(
        cliCmd.file,
        [...cliCmd.args, 'plugin', 'marketplace', 'remove', CODEX_MARKETPLACE_NAME],
        { cwd: managedPluginsDir, timeout: 15_000, env },
      );
      await execCommand(cliCmd.file, [...cliCmd.args, 'plugin', 'marketplace', 'add', '.'], {
        cwd: managedPluginsDir,
        timeout: 15_000,
        env,
      });
    }
  } else {
    await execCommand(cliCmd.file, [...cliCmd.args, 'plugin', 'marketplace', 'add', '.'], {
      cwd: managedPluginsDir,
      timeout: 15_000,
      env,
    });
  }

  // 3. Add plugin, pin .mcp.json to installedPath + nodeExecutable, and re-sync if changed
  const firstAdd = await runCodexJson<{ installedPath?: string }>([
    'plugin',
    'add',
    CODEX_PLUGIN_ID,
    '--json',
  ]);
  const installedPath = firstAdd.installedPath;
  if (!installedPath) {
    return { ok: false, marketplaceRoot: managedPluginsDir, message: 'Codex 未返回插件安装路径。' };
  }

  const pinnedMcp = renderCodexMcpConfig(nodeExecutable, installedPath);
  const currentMcp = await readFile(join(stagedCodexDir, '.mcp.json'), 'utf8');
  if (currentMcp !== pinnedMcp) {
    await writeFile(join(stagedCodexDir, '.mcp.json'), pinnedMcp, 'utf8');
    await runCodexJson(['plugin', 'add', CODEX_PLUGIN_ID, '--json']);
  }

  // 4. Verify enabled state and byte-for-byte file integrity
  const pluginList = await runCodexJson<{
    installed?: Array<{ pluginId?: string; enabled?: boolean }>;
  }>(['plugin', 'list', '--marketplace', CODEX_MARKETPLACE_NAME, '--json']);
  if (!pluginList.installed?.some((item) => item.pluginId === CODEX_PLUGIN_ID && item.enabled)) {
    return {
      ok: false,
      marketplaceRoot: managedPluginsDir,
      installedPath,
      message: `Codex 未启用插件 ${CODEX_PLUGIN_ID}。`,
    };
  }

  for (const rel of CODEX_REQUIRED_FILES) {
    const [srcBuf, dstBuf] = await Promise.all([
      readFile(join(stagedCodexDir, rel)),
      readFile(join(installedPath, rel)),
    ]);
    if (!srcBuf.equals(dstBuf)) {
      return {
        ok: false,
        marketplaceRoot: managedPluginsDir,
        installedPath,
        message: `Codex 安装校验未通过，文件不一致：${rel}`,
      };
    }
  }

  return {
    ok: true,
    marketplaceRoot: managedPluginsDir,
    installedPath,
    migratedFrom,
    message: migratedFrom
      ? `已从旧目录迁移至持久应用目录并启用 ${CODEX_PLUGIN_ID}；请在 Codex 中新建对话（或在 Settings > Hooks 查看可选 Hook）。`
      : `Codex 插件 ${CODEX_PLUGIN_ID} 已安装并验证通过；请在 Codex 中新建对话或重启客户端生效。`,
  };
}

export async function runAgentSetup(
  input: { targets: AgentTarget[]; migrateMarketplace?: boolean },
  opts: AgentDoctorEnvironment = {},
): Promise<AgentSetupResult> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? homedir();
  const appDataDir = opts.appDataDir ?? resolveSessionTreeAppDataDir({ env, platform, home });
  const managedPluginsDir = resolveManagedPluginsDir(appDataDir);
  const pluginsSourceDir = resolvePluginsSourceDir(opts.assetsDir, opts.pluginsSourceDir);

  const runtime = await resolveNodeRuntime({ ...opts, appDataDir });
  const uniqueTargets = Array.from(new Set(input.targets));
  const results: AgentSetupResult['results'] = {};

  if (!runtime.available || !runtime.executablePath) {
    for (const target of uniqueTargets) {
      results[target] = { ok: false, message: runtime.detail };
    }
    const doctor = await runAgentDoctor({ ...opts, appDataDir, pluginsSourceDir });
    return {
      ok: false,
      runtimeUsed: { executablePath: null, source: 'none', version: null },
      results,
      doctor,
    };
  }

  for (const target of uniqueTargets) {
    try {
      if (target === 'antigravity') {
        results.antigravity = await setupAntigravityTarget(
          { ...opts, appDataDir },
          runtime.executablePath,
          pluginsSourceDir,
          managedPluginsDir,
        );
      } else if (target === 'codex') {
        results.codex = await setupCodexTarget(
          { ...opts, appDataDir },
          runtime.executablePath,
          pluginsSourceDir,
          managedPluginsDir,
          input.migrateMarketplace ?? true,
        );
      }
    } catch (err) {
      results[target] = {
        ok: false,
        message: err instanceof Error ? err.message : '安装或修复过程中发生异常。',
      };
    }
  }

  const doctor = await runAgentDoctor({ ...opts, appDataDir, pluginsSourceDir });
  const ok = uniqueTargets.every((target) => results[target]?.ok === true);

  return {
    ok,
    runtimeUsed: {
      executablePath: runtime.executablePath,
      source: runtime.source,
      version: runtime.version,
    },
    results,
    doctor,
  };
}
