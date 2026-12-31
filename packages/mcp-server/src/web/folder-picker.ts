import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

export type FolderPickOutcome =
  | { status: 'selected'; path: string }
  | { status: 'cancelled' }
  | { status: 'unsupported'; reason: string };

export type ExecDialogRunner = (
  file: string,
  args: string[],
  options: { timeout: number; windowsHide: boolean; env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>;

export interface NativeFolderPickerOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  execImpl?: ExecDialogRunner;
}

const WINDOWS_FOLDER_DIALOG_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '[System.Windows.Forms.Application]::EnableVisualStyles()',
  '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }',
  "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{ Description = '选择项目文件夹'; ShowNewFolderButton = $true }",
  'try {',
  '  $result = $dialog.ShowDialog($owner)',
  '  if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) {',
  '    [Console]::Out.Write($dialog.SelectedPath)',
  '  }',
  '} finally {',
  '  $dialog.Dispose()',
  '  $owner.Dispose()',
  '}',
].join('; ');

const MACOS_FOLDER_DIALOG_SCRIPT = 'POSIX path of (choose folder with prompt "选择项目文件夹")';

function normalizePickedOutput(stdout: string): FolderPickOutcome {
  const picked = stdout.trim();
  return picked ? { status: 'selected', path: picked } : { status: 'cancelled' };
}

export async function pickNativeFolder(
  options: NativeFolderPickerOptions = {},
): Promise<FolderPickOutcome> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const timeout = options.timeoutMs ?? 180_000;
  const exec: ExecDialogRunner =
    options.execImpl ??
    (async (file, args, opts) => {
      const out = await runFile(file, args, { ...opts, encoding: 'utf8' });
      return { stdout: String(out.stdout ?? ''), stderr: String(out.stderr ?? '') };
    });

  if (platform === 'win32') {
    try {
      const { stdout } = await exec(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_FOLDER_DIALOG_SCRIPT],
        { timeout, windowsHide: true, env },
      );
      return normalizePickedOutput(stdout);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return {
          status: 'unsupported',
          reason: '未找到系统目录选择组件，请直接输入项目文件夹的绝对路径。',
        };
      }
      throw new Error('无法打开系统文件夹选择窗口，请直接输入项目文件夹的绝对路径。');
    }
  }

  if (platform === 'darwin') {
    try {
      const { stdout } = await exec('osascript', ['-e', MACOS_FOLDER_DIALOG_SCRIPT], {
        timeout,
        windowsHide: true,
        env,
      });
      return normalizePickedOutput(stdout);
    } catch (err) {
      const details = `${(err as { stderr?: string })?.stderr ?? ''} ${(err as Error)?.message ?? ''}`;
      if (details.includes('-128') || /user canceled/i.test(details)) {
        return { status: 'cancelled' };
      }
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return {
          status: 'unsupported',
          reason: '当前环境不支持原生目录弹窗，请直接输入项目文件夹的绝对路径。',
        };
      }
      throw new Error('无法打开 macOS 文件夹选择窗口，请直接输入项目文件夹的绝对路径。');
    }
  }

  if (platform === 'linux') {
    if (!env.DISPLAY?.trim() && !env.WAYLAND_DISPLAY?.trim()) {
      return {
        status: 'unsupported',
        reason: '当前环境未检测到图形桌面，请直接输入项目文件夹的绝对路径。',
      };
    }

    const candidates: Array<[string, string[]]> = [
      ['zenity', ['--file-selection', '--directory', '--title=选择项目文件夹']],
      ['kdialog', ['--getexistingdirectory', env.HOME || '/', '--title', '选择项目文件夹']],
    ];

    for (const [cmd, args] of candidates) {
      try {
        const { stdout } = await exec(cmd, args, { timeout, windowsHide: true, env });
        return normalizePickedOutput(stdout);
      } catch (err) {
        const nodeErr = err as NodeJS.ErrnoException & { code?: number | string; stdout?: string };
        if (nodeErr?.code === 'ENOENT') {
          continue;
        }
        // Both zenity and kdialog exit with code 1 when the user cancels the dialog.
        if (typeof nodeErr?.code === 'number' && nodeErr.code === 1 && !String(nodeErr.stdout ?? '').trim()) {
          return { status: 'cancelled' };
        }
        throw new Error('无法打开系统文件夹选择窗口，请直接输入项目文件夹的绝对路径。');
      }
    }

    return {
      status: 'unsupported',
      reason: '未检测到系统目录选择器（zenity 或 kdialog），请直接输入项目文件夹的绝对路径。',
    };
  }

  return {
    status: 'unsupported',
    reason: '当前系统暂不支持原生文件夹弹窗，请直接输入项目文件夹的绝对路径。',
  };
}
