import { execFile as execFileCb, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { withTreeWriteLock } from '@session-tree/core';
import {
  parseWebRuntimeRecord,
  readWebRuntimeRecord,
  removeWebRuntimeRecord,
  resolveBundledAppDir,
  resolveSessionTreeAppDataDir,
  type WebRuntimeRecord,
} from './app-data.js';
import { daemonStopPath, isPidAlive } from './web-runtime.js';
import {
  compareSemver,
  resolveNodeRuntime,
  type AgentDoctorEnvironment,
  type ResolvedNodeRuntime,
} from './agent-doctor.js';

const execFileAsync = promisify(execFileCb);

export interface WebFocusTarget {
  workspacePath?: string;
  treeId?: string;
  nodeId?: string;
}

export interface SpawnBackgroundRequest {
  file: string;
  args: string[];
  cwd: string;
  kind: 'tray' | 'node';
}

export interface EnsureAndOpenWebOptions {
  appDataDir?: string;
  workspacePath?: string;
  workspaces?: string[];
  treeId?: string;
  nodeId?: string;
  port?: number;
  open?: boolean;
  preferNode?: boolean;
  platform?: NodeJS.Platform;
  trayExePath?: string | null;
  serverEntryPath?: string | null;
  /** Version of the portable web bundle supplied by the CLI. */
  version?: string;
  fallbackServerPaths?: string[];
  defaultPort?: number;
  probeDefaultPort?: boolean;
  probeTimeoutMs?: number;
  startupTimeoutMs?: number;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
  resolveRuntime?: (opts: AgentDoctorEnvironment) => Promise<ResolvedNodeRuntime>;
  spawnBackground?: (req: SpawnBackgroundRequest) => Promise<void> | void;
  openBrowser?: (url: string) => Promise<void>;
}

export interface EnsureAndOpenWebResult {
  port: number;
  url: string;
  launched: boolean;
}

export function buildWebFocusUrl(port: number, target: WebFocusTarget = {}): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('无效的本地网页服务端口。');
  }
  const url = new URL(`http://127.0.0.1:${port}/`);
  const ws = target.workspacePath?.trim();
  const treeId = target.treeId?.trim();
  const nodeId = target.nodeId?.trim();
  if (ws) url.searchParams.set('openWorkspace', ws);
  if (treeId) url.searchParams.set('treeId', treeId);
  if (nodeId) url.searchParams.set('nodeId', nodeId);
  return url.toString();
}

export async function probeSessionTreeWeb(
  port: number,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<boolean> {
  return !!await probeWebRuntime(port, opts);
}

async function probeWebRuntime(
  port: number,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number },
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const fetchFn = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/api/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Tree': 'web',
      },
      body: '{}',
      redirect: 'error',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 700),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { projects?: unknown } & Partial<WebRuntimeRecord>;
    if (!Array.isArray(data?.projects)) return null;
    const { pid, startedAt, version, mode } = data;
    return {
      port, version: typeof version === 'string' ? version : undefined,
      owner: parseWebRuntimeRecord({ port, pid, startedAt, version, mode }),
    };
  } catch {
    return null;
  }
}

export async function openExternalWebUrl(
  url: string,
  opts: {
    platform?: NodeJS.Platform;
    execFileImpl?: (
      file: string,
      args: string[],
      options: { windowsHide?: boolean; timeout?: number; env?: NodeJS.ProcessEnv },
    ) => Promise<unknown>;
  } = {},
): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') {
    throw new Error('仅允许打开本机 127.0.0.1 的 SessionTree 网页地址。');
  }
  const safeUrl = parsed.toString();
  const platform = opts.platform ?? process.platform;
  const run = opts.execFileImpl ?? ((file, args, options) => execFileAsync(file, args, options));
  if (platform === 'win32') {
    await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-Command',
        "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:ST_WEB_URL",
      ],
      {
        windowsHide: true,
        timeout: 6000,
        env: { ...process.env, ST_WEB_URL: safeUrl },
      },
    );
    return;
  }
  await run(platform === 'darwin' ? 'open' : 'xdg-open', [safeUrl], { timeout: 6000 });
}

function defaultSpawnBackground(req: SpawnBackgroundRequest): void {
  const child = spawn(req.file, req.args, {
    cwd: req.cwd,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

async function preRegisterWorkspace(
  port: number,
  workspacePath: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string> {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/api/add-project`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Tree': 'web',
      },
      body: JSON.stringify({ path: workspacePath }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) {
      // A junction/symlink can resolve to a different path in the server's project list.
      const { id, projects } = await res.json() as { id: string; projects: Array<{ id: string; path: string }> };
      return projects.find(project => project.id === id)?.path ?? workspacePath;
    }
  } catch { /* The picker will ask the user to confirm unregistered paths. */ }
  return workspacePath;
}

export async function ensureAndOpenWebApp(
  opts: EnsureAndOpenWebOptions = {},
): Promise<EnsureAndOpenWebResult> {
  const platform = opts.platform ?? process.platform;
  const appDataDir = opts.appDataDir ?? resolveSessionTreeAppDataDir({ platform });
  const fetchImpl = opts.fetchImpl ?? fetch;
  const probeTimeoutMs = opts.probeTimeoutMs ?? 700;
  const explicitPort = opts.port;
  if (explicitPort !== undefined && (!Number.isInteger(explicitPort) || explicitPort < 1 || explicitPort > 65535)) {
    throw new Error('无效的本地网页服务端口。');
  }
  const defaultPort = opts.defaultPort ?? 3721;
  const probeDefault = opts.probeDefaultPort !== false;

  // Serialize successive npx launches so two upgrades cannot replace the same bundle.
  const start = async () => {
    const record = await readWebRuntimeRecord(appDataDir);
    const probe = (port: number) => probeWebRuntime(port, { fetchImpl, timeoutMs: probeTimeoutMs });
    const findLive = async () => {
      if (explicitPort !== undefined) return probe(explicitPort);
      const known = record && await probe(record.port);
      if (known) return known;
      return probeDefault && defaultPort !== record?.port ? probe(defaultPort) : null;
    };

    const live = await findLive();
    let upgrading: WebRuntimeRecord | undefined;
    if (live) {
      // Prefer the running process over a stale file. Never upgrade a tray or foreground server.
      const registered = record?.port === live.port ? record : null;
      const owner = live.owner ?? registered;
      const version = live.version ?? owner?.version;
      if (opts.version && opts.serverEntryPath && (!version || compareSemver(version, opts.version) < 0)) {
        if (owner?.mode === 'daemon') upgrading = owner;
        // Only a local record plus a verified command line can authorize a legacy OS signal.
        else if (!live.owner && registered && await isLegacyDaemon(registered, platform)) upgrading = registered;
      }
      if (!upgrading) return { port: live.port, launched: false };
    }

    const spawnBg = opts.spawnBackground ?? defaultSpawnBackground;
    const bundledAppDir = resolveBundledAppDir(appDataDir);
    const useTray = !live && !opts.preferNode && explicitPort === undefined;
    const trayCandidate = opts.trayExePath !== undefined ? opts.trayExePath
      : platform === 'win32' ? join(bundledAppDir, 'SessionTree.exe') : null;
    const useInstalledTray = useTray && trayCandidate && existsSync(trayCandidate) &&
      existsSync(join(dirname(trayCandidate), 'server.mjs'));
    const daemonPort = live?.port ?? explicitPort;

    if (useInstalledTray) {
      await spawnBg({
        file: trayCandidate,
        args: ['--background'],
        cwd: dirname(trayCandidate),
        kind: 'tray',
      });
    } else {
      const serverCandidates = [opts.serverEntryPath, join(bundledAppDir, 'server.mjs'), ...(opts.fallbackServerPaths ?? [])];
      let serverEntry = serverCandidates.find((item): item is string => !!item && existsSync(item));
      if (!serverEntry) {
        throw new Error('未找到本地 SessionTree 网页服务程序，请先运行安装或构建（pnpm run build）。');
      }

      const resolveRt = opts.resolveRuntime ?? resolveNodeRuntime;
      const runtime = await resolveRt({ appDataDir, platform });
      if (!runtime.available || !runtime.executablePath) {
        throw new Error('未检测到可用的 Node.js 20+ 运行时，无法自动启动网页服务。');
      }

      if (upgrading) await stopDaemon(appDataDir, upgrading, opts.startupTimeoutMs ?? 8000);
      if (opts.version && serverEntry === opts.serverEntryPath) {
        serverEntry = await persistCliWeb(dirname(serverEntry), bundledAppDir);
      }
      const daemonArgs = [serverEntry, '--daemon'];
      if (daemonPort !== undefined) daemonArgs.push(`--port=${daemonPort}`);
      await spawnBg({
        file: runtime.executablePath,
        args: daemonArgs,
        cwd: dirname(serverEntry),
        kind: 'node',
      });
    }

    const deadline = Date.now() + (opts.startupTimeoutMs ?? 8000);
    while (Date.now() < deadline) {
      await delay(opts.pollIntervalMs ?? 120);
      const current = await readWebRuntimeRecord(appDataDir);
      const port = daemonPort ?? current?.port ?? (probeDefault ? defaultPort : undefined);
      if (port === undefined) continue;
      const started = await probe(port);
      if (!started) continue;
      if (!useInstalledTray && opts.version && (!started.version || compareSemver(started.version, opts.version) < 0)) {
        throw new Error('启动后的 SessionTree 网页服务版本与安装包不符。');
      }
      return { port: started.port, launched: true };
    }
    throw new Error('本地 SessionTree 网页服务启动超时，请稍后重试。');
  };
  const { port, launched } = opts.version
    ? await withTreeWriteLock(join(appDataDir, '.web-launch'), start)
    : await start();

  const allWorkspaces = Array.from(
    new Set([opts.workspacePath, ...(opts.workspaces ?? [])].map((w) => w?.trim()).filter(Boolean) as string[]),
  );
  let cleanWorkspace: string | undefined;
  for (const ws of allWorkspaces) {
    const registered = await preRegisterWorkspace(port, ws, fetchImpl, probeTimeoutMs);
    cleanWorkspace ??= registered;
  }

  const url = buildWebFocusUrl(port, {
    workspacePath: cleanWorkspace,
    treeId: opts.treeId,
    nodeId: opts.nodeId,
  });

  if (opts.open !== false) {
    const openBrowser = opts.openBrowser ?? ((targetUrl: string) => openExternalWebUrl(targetUrl, { platform }));
    await openBrowser(url);
  }

  return { port, url, launched };
}

async function persistCliWeb(source: string, appDir: string): Promise<string> {
  // An explicit --port may coexist with the installed tray. Leave its assets and private Node intact.
  const target = existsSync(join(appDir, 'SessionTree.exe')) ? join(appDir, 'npx') : appDir;
  if (resolve(source) !== resolve(target)) {
    await mkdir(target, { recursive: true });
    await cp(source, target, {
      recursive: true, force: true,
      filter: path => !/^(?:node\.path|.*\.exe)$/i.test(basename(path)),
    });
  }
  return join(target, 'server.mjs');
}

async function readProcessCommandLine(pid: number, platform: NodeJS.Platform): Promise<string | null> {
  try {
    if (platform === 'win32') {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "(Get-CimInstance Win32_Process -Filter ('ProcessId=' + $env:ST_PID)).CommandLine",
        ],
        { windowsHide: true, timeout: 4000, env: { ...process.env, ST_PID: String(pid) } },
      );
      return stdout.trim() || null;
    }
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'args='], {
      timeout: 3000,
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function isLegacyDaemon(record: WebRuntimeRecord, platform: NodeJS.Platform) {
  if (record.mode || record.pid === process.pid || !isPidAlive(record.pid)) return false;
  const command = await readProcessCommandLine(record.pid, platform);
  return !!command && /[\\/]server\.mjs"?\s+--daemon(?:\s|$)/i.test(command);
}

async function stopDaemon(dir: string, owner: WebRuntimeRecord, timeoutMs: number) {
  if (!isPidAlive(owner.pid)) return;
  const stopPath = daemonStopPath(dir, owner);
  // Legacy releases only support SIGTERM. Callers must verify their command line first.
  if (!owner.mode) process.kill(owner.pid, 'SIGTERM');
  else await writeFile(stopPath, '', { flag: 'wx' }).catch(err => {
    if (err.code !== 'EEXIST') throw err;
  });
  try {
    const deadline = Date.now() + timeoutMs;
    while (isPidAlive(owner.pid)) {
      if (Date.now() >= deadline) throw new Error('旧版 SessionTree 后台仍在处理请求，请稍后重试。');
      await delay(100);
    }
    await removeWebRuntimeRecord(dir, owner.pid, owner.port);
  } finally {
    if (owner.mode) await rm(stopPath, { force: true });
  }
}

export async function stopLocalWebService(
  opts: {
    appDataDir?: string;
    platform?: NodeJS.Platform;
    trayExePath?: string | null;
    timeoutMs?: number;
  } = {},
): Promise<{ stoppedTray: boolean; stoppedDaemonPid: number | null }> {
  const platform = opts.platform ?? process.platform;
  const appDataDir = opts.appDataDir ?? resolveSessionTreeAppDataDir({ platform });
  const timeoutMs = opts.timeoutMs ?? 8000;
  let stoppedTray = false;
  let stoppedDaemonPid: number | null = null;

  if (platform === 'win32') {
    const trayExe =
      opts.trayExePath !== undefined
        ? opts.trayExePath
        : join(resolveBundledAppDir(appDataDir), 'SessionTree.exe');
    if (trayExe && existsSync(trayExe)) {
      try {
        await execFileAsync(trayExe, ['--exit'], { windowsHide: true, timeout: 5000 });
        stoppedTray = true;
      } catch {
        // ignore if tray not running or inaccessible
      }
    }
  }

  const record = await readWebRuntimeRecord(appDataDir);
  if (record && !isPidAlive(record.pid)) {
    await removeWebRuntimeRecord(appDataDir, record.pid, record.port);
  } else if (record && (record.mode === 'daemon' || await isLegacyDaemon(record, platform))) {
    await stopDaemon(appDataDir, record, timeoutMs);
    stoppedDaemonPid = record.pid;
  }

  return { stoppedTray, stoppedDaemonPid };
}
