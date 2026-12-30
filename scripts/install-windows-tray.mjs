import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('系统托盘目前支持 Windows。');
const web = fileURLToPath(new URL('../dist/web/', import.meta.url));
const target = join(process.env.LOCALAPPDATA, 'SessionTree', 'app');
const bundled = process.argv.includes('--bundled');
const files = ['SessionTree.exe', 'server.mjs', 'index.html', 'app.js',
  'shared.css', 'styles.css', 'favicon.svg', 'icons.svg'];
if (bundled) files.push('node.exe', 'NODE-LICENSE.txt', 'LICENSE', 'THIRD-PARTY-NOTICES.txt');
const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');

await mkdir(target, { recursive: true });
for (const file of files) {
  // Copy the executable first. Windows locks it while the tray is running.
  const from = join(web, file), to = join(target, file);
  try {
    await copyFile(from, to);
  } catch (err) {
    if (file === 'SessionTree.exe' && ['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
      throw new Error('请先从系统托盘退出 SessionTree，再重新安装。 Exit SessionTree from the tray and try again.', { cause: err });
    }
    throw err;
  }
  if (!(await readFile(from)).equals(await readFile(to))) throw new Error('安装校验失败 ' + file);
}
const node = bundled ? join(target, 'node.exe') : process.execPath;
const nodePath = join(target, 'node.path');
await writeFile(nodePath, node);
if (await readFile(nodePath, 'utf8') !== node) throw new Error('Failed to verify node.path');

// Use the user's actual shell folders, including redirected desktops.
execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', `
  $ErrorActionPreference = 'Stop'
  $shell = New-Object -ComObject WScript.Shell
  $exe = Join-Path $env:ST_TRAY_DIR 'SessionTree.exe'
  foreach ($folder in @('DesktopDirectory','Programs')) {
    $path = Join-Path ([Environment]::GetFolderPath($folder)) 'SessionTree.lnk'
    $link = $shell.CreateShortcut($path)
    if ((Test-Path -LiteralPath $path) -and $link.TargetPath -ne $exe) {
      throw "A different shortcut already exists at $path"
    }
    $link.TargetPath = $exe
    $link.Arguments = ''
    $link.WorkingDirectory = $env:ST_TRAY_DIR
    $link.IconLocation = "$exe,0"
    $link.Save()
  }
`], { windowsHide: true, stdio: 'inherit', env: { ...process.env, ST_TRAY_DIR: target } });
console.log('✓ Installed Windows tray and verified', files.length + 1, 'files at', target);
console.log('✓ Created desktop and Start menu shortcuts for SessionTree.');
