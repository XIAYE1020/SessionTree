import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

type Command = { file: string; args: string[] };
const run = promisify(execFile);
let desktopCli: string | undefined;

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

// The Microsoft Store desktop app adds its private CLI directory only to its
// own subprocesses. Other hosts must locate the current user's installed build.
async function installedDesktopCli(): Promise<string | undefined> {
  if (desktopCli && isFile(desktopCli)) return desktopCli;
  const ps = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await run(ps, ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-AppxPackage -Name 'OpenAI.Codex' | Select-Object -First 1 -ExpandProperty InstallLocation",
  ], { windowsHide: true, timeout: 6000, encoding: 'utf8' });
  const root = stdout.trim();
  if (!win32.isAbsolute(root)) return;
  desktopCli = win32.join(root, 'app', 'resources', 'codex.exe');
  return desktopCli;
}

export type CodexCliCommand = Command;

export async function resolveWindowsCodex(
  env: NodeJS.ProcessEnv = process.env,
  exists = isFile,
  lookup = installedDesktopCli,
  nodeExecutable = process.execPath,
): Promise<Command> {
  const configured = env.SESSION_TREE_CODEX_PATH?.trim();
  const valid = (path?: string): path is string =>
    !!path && win32.isAbsolute(path) && /\.exe$/i.test(path) && exists(path);
  if (configured) {
    if (!valid(configured)) throw new Error('SESSION_TREE_CODEX_PATH 应指向本机 codex.exe 的绝对路径。');
    return { file: configured, args: [] };
  }
  const runtime = env.CODEX_APP_RUNTIME_CLI_PATH?.trim();
  if (valid(runtime)) return { file: runtime, args: [] };
  for (const raw of (env.PATH ?? env.Path ?? '').split(';')) {
    const directory = raw.trim().replace(/^"|"$/g, '');
    if (!win32.isAbsolute(directory)) continue;
    const exe = win32.join(directory, 'codex.exe');
    if (valid(exe)) return { file: exe, args: [] };
    // npm installs a .cmd shim on Windows. Run its JS entry point without a shell.
    if (exists(win32.join(directory, 'codex.cmd'))) {
      const entry = win32.join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (exists(entry)) return { file: nodeExecutable, args: [entry] };
    }
  }
  const desktop = await lookup().catch(() => undefined);
  if (valid(desktop)) return { file: desktop, args: [] };
  throw new Error('找不到 Codex CLI。请安装 Codex 桌面端或 CLI，或把 SESSION_TREE_CODEX_PATH 设为 codex.exe 的绝对路径后重启宿主。');
}
