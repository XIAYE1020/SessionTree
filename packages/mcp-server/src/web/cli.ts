import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import release from '../../package.json' with { type: 'json' };
import {
  runAgentDoctor,
  runAgentSetup,
  type AgentDoctorEnvironment,
  type AgentDoctorReport,
  type AgentTarget,
} from './agent-doctor.js';
import { resolveSessionTreeAppDataDir } from './app-data.js';
import { trackWebRuntime, webIdentity } from './web-runtime.js';
import { listenWebServer } from './listener.js';
import { createWebServer } from './server.js';
import {
  buildWebFocusUrl,
  ensureAndOpenWebApp,
  openExternalWebUrl,
  stopLocalWebService,
  type EnsureAndOpenWebOptions,
} from './web-launcher.js';

export interface SessionTreeCliOptions {
  webDir?: string;
  appDataDir?: string;
  version?: string;
  cwd?: string;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  doctorEnv?: AgentDoctorEnvironment;
  webLauncherOverrides?: Partial<EnsureAndOpenWebOptions>;
  keepForegroundAlive?: boolean;
}

function resolveDefaultWebDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, 'web'),
    resolve(here, '../dist/web'),
    resolve(here, '../../../../dist/web'),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'server.mjs'))) {
      return candidate;
    }
  }
  return candidates[0]!;
}

function resolveCliVersion(webDir: string): string {
  const candidates = [
    resolve(dirname(fileURLToPath(import.meta.url)), '../package.json'),
    resolve(webDir, '../../package.json'),
    resolve(dirname(fileURLToPath(import.meta.url)), '../../../../package.json'),
  ];
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: string };
      if (parsed?.version) return parsed.version;
    } catch {
      // try next
    }
  }
  return release.version;
}

function printHelp(out: (line: string) => void, version: string): void {
  out(`SessionTree v${version} - Tree-structured research discussions for Codex & Antigravity`);
  out('');
  out(`Run without installing: npx https://github.com/XIAYE1020/SessionTree/releases/download/v${version}/session-tree-${version}.tgz`);
  out('Usage:');
  out('  session-tree [options]          Start or open the local web app');
  out('  session-tree setup [targets...] Configure Antigravity and/or Codex plugins');
  out('  session-tree doctor             Check Node runtime & client plugin health');
  out('  session-tree stop               Stop the background local web service');
  out('');
  out('Web Options:');
  out('  --port=<n>             Port to listen on (default: 3721)');
  out('  --workspace=<path>     Workspace folder to register and open (repeatable)');
  out('  --tree=<id>            Optional treeId to focus');
  out('  --node=<id>            Optional nodeId to focus');
  out('  --no-open              Start/reuse server without opening browser');
  out('  --foreground           Run web server in foreground (Ctrl+C to stop)');
  out('  --isolated             Disable auto-discovery in foreground mode');
  out('');
  out('Setup & Doctor Options:');
  out('  antigravity | codex | all   Targets to install/repair (auto-detected if omitted)');
  out('  --antigravity / --codex     Explicit target flags');
  out('  --no-migrate                Do not migrate an external Codex marketplace');
  out('  --json                      Print machine-readable JSON output');
  out('  -v, --version               Print version');
  out('  -h, --help                  Show this help');
}

interface ParsedCliArgs {
  command: 'web' | 'setup' | 'doctor' | 'stop' | 'help' | 'version';
  positionals: string[];
  port?: number;
  workspaces: string[];
  treeId?: string;
  nodeId?: string;
  noOpen: boolean;
  foreground: boolean;
  isolated: boolean;
  json: boolean;
  migrateMarketplace: boolean;
  targetFlags: Set<AgentTarget | 'all'>;
}

function takeValue(argv: string[], idx: number, eqPrefix: string): { value: string; nextIdx: number } {
  const arg = argv[idx]!;
  if (arg.startsWith(eqPrefix)) {
    return { value: arg.slice(eqPrefix.length), nextIdx: idx };
  }
  const next = argv[idx + 1];
  if (!next || next.startsWith('-')) {
    throw new Error(`参数 ${arg} 缺少取值。`);
  }
  return { value: next, nextIdx: idx + 1 };
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  let command: ParsedCliArgs['command'] | null = null;
  const positionals: string[] = [];
  let port: number | undefined;
  const workspaces: string[] = [];
  let treeId: string | undefined;
  let nodeId: string | undefined;
  let noOpen = false;
  let foreground = false;
  let isolated = false;
  let json = false;
  let migrateMarketplace = true;
  const targetFlags = new Set<AgentTarget | 'all'>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '-h' || arg === '--help') {
      command = 'help';
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      command = 'version';
      continue;
    }
    if (arg === '--no-open') {
      noOpen = true;
      continue;
    }
    if (arg === '--foreground') {
      foreground = true;
      continue;
    }
    if (arg === '--isolated') {
      isolated = true;
      continue;
    }
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--no-migrate') {
      migrateMarketplace = false;
      continue;
    }
    if (arg === '-y' || arg === '--yes') {
      continue;
    }
    if (arg === '--antigravity') {
      targetFlags.add('antigravity');
      continue;
    }
    if (arg === '--codex') {
      targetFlags.add('codex');
      continue;
    }
    if (arg === '--all') {
      targetFlags.add('all');
      continue;
    }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const { value, nextIdx } = takeValue(argv, i, '--port=');
      i = nextIdx;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`无效端口号: ${value}（应为 1-65535 的整数）。`);
      }
      port = parsed;
      continue;
    }
    if (arg === '--workspace' || arg.startsWith('--workspace=')) {
      const { value, nextIdx } = takeValue(argv, i, '--workspace=');
      i = nextIdx;
      if (!value.trim()) throw new Error('工作区路径不能为空。');
      workspaces.push(value.trim());
      continue;
    }
    if (arg === '--tree' || arg.startsWith('--tree=') || arg === '--tree-id' || arg.startsWith('--tree-id=')) {
      const prefix = arg.startsWith('--tree-id') ? '--tree-id=' : '--tree=';
      const { value, nextIdx } = takeValue(argv, i, prefix);
      i = nextIdx;
      treeId = value.trim() || undefined;
      continue;
    }
    if (arg === '--node' || arg.startsWith('--node=') || arg === '--node-id' || arg.startsWith('--node-id=')) {
      const prefix = arg.startsWith('--node-id') ? '--node-id=' : '--node=';
      const { value, nextIdx } = takeValue(argv, i, prefix);
      i = nextIdx;
      nodeId = value.trim() || undefined;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`未知选项: ${arg}。运行 "session-tree --help" 查看用法。`);
    }

    if (!command) {
      if (arg === 'web' || arg === 'start' || arg === 'open') {
        command = 'web';
        continue;
      }
      if (arg === 'setup' || arg === 'doctor' || arg === 'stop' || arg === 'help' || arg === 'version') {
        command = arg;
        continue;
      }
    }
    positionals.push(arg);
  }

  return {
    command: command ?? 'web',
    positionals,
    port,
    workspaces,
    treeId,
    nodeId,
    noOpen,
    foreground,
    isolated,
    json,
    migrateMarketplace,
    targetFlags,
  };
}

function formatDoctorReport(report: AgentDoctorReport, out: (line: string) => void): void {
  const { runtime, agents } = report;
  const rtTag = runtime.available ? '✓' : '✗';
  out(`SessionTree Doctor (bundle v${report.bundledVersion})`);
  out(`  ${rtTag} Node Runtime: ${runtime.detail}`);
  out('');
  const agy = agents.antigravity;
  const agyTag = agy.status === 'ready' ? '✓' : agy.status === 'offline' ? '•' : '!';
  out(`  ${agyTag} Antigravity [${agy.status}]: ${agy.summary}`);
  out(`    - Plugin dir: ${agy.pluginDir}`);
  out(`    - Node bind:  ${agy.nodeBinding.detail}`);
  out(`    - Live LS:    ${agy.connection.detail}`);
  out('');
  const codex = agents.codex;
  const codexTag = codex.status === 'ready' ? '✓' : '!';
  out(`  ${codexTag} Codex [${codex.status}]: ${codex.summary}`);
  out(`    - CLI:        ${codex.cli.found ? codex.cli.detail : codex.cli.detail}`);
  out(`    - Auth:       ${codex.auth.detail}`);
  out(`    - Market:     ${codex.marketplace.detail}`);
  out(`    - Node bind:  ${codex.nodeBinding.detail}`);
  if (report.overallStatus !== 'ready') {
    out('');
    out('Tip: Run "session-tree setup" to install or repair detected plugins.');
  }
}

function resolveSetupTargets(parsed: ParsedCliArgs): AgentTarget[] | 'auto' {
  const selected = new Set<AgentTarget>();
  let includeAll = parsed.targetFlags.has('all');
  if (parsed.targetFlags.has('antigravity')) selected.add('antigravity');
  if (parsed.targetFlags.has('codex')) selected.add('codex');

  for (const item of parsed.positionals) {
    const normalized = item.trim().toLowerCase();
    if (normalized === 'all') {
      includeAll = true;
    } else if (normalized === 'antigravity' || normalized === 'agy') {
      selected.add('antigravity');
    } else if (normalized === 'codex') {
      selected.add('codex');
    } else {
      throw new Error(`未知 setup 目标: ${item}（支持 antigravity、codex 或 all）。`);
    }
  }

  if (includeAll) return ['antigravity', 'codex'];
  if (selected.size > 0) return Array.from(selected);
  return 'auto';
}

export async function runSessionTreeCli(
  argv: string[],
  opts: SessionTreeCliOptions = {},
): Promise<number> {
  const out = opts.stdout ?? ((line: string) => console.log(line));
  const errOut = opts.stderr ?? ((line: string) => console.error(line));
  const webDir = opts.webDir ?? resolveDefaultWebDir();
  const version = opts.version ?? resolveCliVersion(webDir);
  const cwd = opts.cwd ?? process.cwd();
  const appDataDir = opts.appDataDir ?? resolveSessionTreeAppDataDir();
  const doctorEnv: AgentDoctorEnvironment = {
    appDataDir,
    assetsDir: webDir,
    pluginsSourceDir: join(webDir, 'plugins'),
    ...opts.doctorEnv,
  };

  let parsed: ParsedCliArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    errOut(err instanceof Error ? err.message : String(err));
    return 1;
  }

  if (parsed.command === 'help') {
    printHelp(out, version);
    return 0;
  }
  if (parsed.command === 'version') {
    out(`session-tree v${version}`);
    return 0;
  }

  if (parsed.command === 'doctor') {
    const report = await runAgentDoctor(doctorEnv);
    if (parsed.json) {
      out(JSON.stringify(report, null, 2));
    } else {
      formatDoctorReport(report, out);
    }
    return report.runtime.available ? 0 : 1;
  }

  if (parsed.command === 'setup') {
    let targets: AgentTarget[] | 'auto';
    try {
      targets = resolveSetupTargets(parsed);
    } catch (err) {
      errOut(err instanceof Error ? err.message : String(err));
      return 1;
    }

    if (targets === 'auto') {
      const report = await runAgentDoctor(doctorEnv);
      const detected: AgentTarget[] = [];
      if (report.agents.antigravity.clientDetected || report.agents.antigravity.installed) {
        detected.push('antigravity');
      }
      if (report.agents.codex.cli.found) {
        detected.push('codex');
      }
      if (detected.length === 0) {
        if (parsed.json) {
          out(
            JSON.stringify(
              {
                ok: true,
                skipped: true,
                reason: 'no_clients_detected',
                doctor: report,
              },
              null,
              2,
            ),
          );
        } else {
          out('未检测到本机 Antigravity 或 Codex 客户端，已跳过自动配置。');
          out('如需强制预写入配置，请运行：session-tree setup --all');
        }
        return 0;
      }
      targets = detected;
    }

    const result = await runAgentSetup(
      { targets, migrateMarketplace: parsed.migrateMarketplace },
      doctorEnv,
    );

    if (parsed.json) {
      out(JSON.stringify(result, null, 2));
    } else {
      out(`Node Runtime: ${result.runtimeUsed.executablePath ?? 'none'} (${result.runtimeUsed.source})`);
      for (const target of targets) {
        const outcome = result.results[target];
        if (!outcome) continue;
        out(`${outcome.ok ? '✓' : '✗'} ${target}: ${outcome.message}`);
      }
    }
    return result.ok ? 0 : 1;
  }

  if (parsed.command === 'stop') {
    const stopped = await stopLocalWebService({ appDataDir });
    if (parsed.json) {
      out(JSON.stringify(stopped, null, 2));
    } else if (stopped.stoppedTray || stopped.stoppedDaemonPid) {
      const parts = [];
      if (stopped.stoppedTray) parts.push('Windows tray');
      if (stopped.stoppedDaemonPid) parts.push(`background web server (PID ${stopped.stoppedDaemonPid})`);
      out(`✓ Stopped ${parts.join(' and ')}.`);
    } else {
      out('SessionTree web service is not running.');
    }
    return 0;
  }

  // Default command: start/reuse web app
  if (parsed.positionals.length > 0) {
    errOut(`未知命令或参数: ${parsed.positionals[0]}。运行 "session-tree --help" 查看用法。`);
    return 1;
  }

  const resolvedWorkspaces: string[] = [];
  for (const rawWs of parsed.workspaces) {
    const abs = resolve(cwd, rawWs);
    try {
      if (!statSync(abs).isDirectory()) {
        errOut(`工作区路径必须是文件夹: ${abs}`);
        return 1;
      }
      resolvedWorkspaces.push(realpathSync(abs));
    } catch {
      errOut(`找不到工作区文件夹: ${abs}`);
      return 1;
    }
  }

  const serverEntryPath = join(webDir, 'server.mjs');
  if (!existsSync(serverEntryPath)) {
    errOut(`未找到预编译网页服务入口 (${serverEntryPath})。请先运行 pnpm run build。`);
    return 1;
  }

  if (parsed.foreground) {
    const fgAppDataDir = parsed.isolated ? undefined : appDataDir;
    const runtime = webIdentity('foreground', version);
    const workspaces = resolvedWorkspaces.length ? resolvedWorkspaces : [cwd];
    const server = await createWebServer({
      runtime,
      assets: webDir,
      workspaces,
      includeKnown: !parsed.isolated,
      appDataDir: fgAppDataDir,
      viewFile: fgAppDataDir ? join(fgAppDataDir, 'views.json') : undefined,
      doctorEnv,
      onAntigravityActivity: recordWorkspaceContext,
    });
    const bound = await listenWebServer(server, parsed.port ?? 3721);
    if (fgAppDataDir) await trackWebRuntime(server, fgAppDataDir, bound, runtime);
    const url = buildWebFocusUrl(bound, {
      workspacePath: resolvedWorkspaces[0],
      treeId: parsed.treeId,
      nodeId: parsed.nodeId,
    });
    out(parsed.json ? JSON.stringify({ port: bound, url, foreground: true }) : `SessionTree  ${url}`);
    if (!parsed.noOpen) {
      await openExternalWebUrl(url).catch(() => {});
    }
    if (opts.keepForegroundAlive !== false) {
      await new Promise<void>((resolveStop) => {
        const stop = () => {
          server.close(() => resolveStop());
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        server.once('close', () => resolveStop());
      });
    } else {
      server.close();
    }
    return 0;
  }

  try {
    const result = await ensureAndOpenWebApp({
      appDataDir,
      port: parsed.port,
      open: !parsed.noOpen,
      preferNode: parsed.port !== undefined || Boolean(opts.webLauncherOverrides?.preferNode),
      workspacePath: resolvedWorkspaces[0],
      workspaces: resolvedWorkspaces,
      treeId: parsed.treeId,
      nodeId: parsed.nodeId,
      serverEntryPath,
      version,
      ...opts.webLauncherOverrides,
    });
    if (parsed.json) {
      out(JSON.stringify(result, null, 2));
    } else {
      out(
        `SessionTree ${result.launched ? 'started' : 'running'} at ${result.url}` +
          (parsed.noOpen ? '' : ' (opened in browser)'),
      );
    }
    return 0;
  } catch (err) {
    errOut(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const isDirectMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /(?:^|[\\/])cli\.(?:mjs|js|ts)$/.test(process.argv[1]!);

if (isDirectMain) {
  runSessionTreeCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
