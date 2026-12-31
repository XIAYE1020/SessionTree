import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, open, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('系统托盘目前支持 Windows。');
const web = fileURLToPath(new URL('../dist/web/', import.meta.url));
const appDataDir =
  process.env.SESSION_TREE_APP_DATA_DIR?.trim() || join(process.env.LOCALAPPDATA, 'SessionTree');
const target = join(appDataDir, 'app');
const args = process.argv.slice(2);
const bundled = args.includes('--bundled');
const noShortcuts = args.includes('--no-shortcuts');
const setupArg = args.find((arg) => arg.startsWith('--setup-agents='));
const setupTargets = setupArg
  ? setupArg
      .slice('--setup-agents='.length)
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item === 'antigravity' || item === 'codex')
  : [];

const files = [
  'SessionTree.exe',
  'server.mjs',
  'index.html',
  'app.js',
  'shared.css',
  'styles.css',
  'favicon.svg',
  'icons.svg',
];
if (bundled) files.push('node.exe', 'NODE-LICENSE.txt', 'LICENSE', 'THIRD-PARTY-NOTICES.txt');
const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');

const isBusy = err => ['EPERM', 'EBUSY', 'EACCES'].includes(err.code);

// Compare the private runtime in chunks. Two complete node.exe buffers can exceed 190 MB.
async function identicalRuntime(from, to) {
  const src = await open(from, 'r');
  let dst;
  try {
    dst = await open(to, 'r');
    const { size } = await src.stat();
    if ((await dst.stat()).size !== size) return false;
    const a = Buffer.allocUnsafe(1024 * 1024);
    const b = Buffer.allocUnsafe(a.length);
    for (let offset = 0; offset < size;) {
      const len = Math.min(size - offset, a.length);
      const [x, y] = await Promise.all([src.read(a, 0, len, offset), dst.read(b, 0, len, offset)]);
      if (x.bytesRead !== len || y.bytesRead !== len || !a.subarray(0, len).equals(b.subarray(0, len))) return false;
      offset += len;
    }
    return true;
  } finally {
    await Promise.all([src.close(), dst?.close()]);
  }
}

async function installBundledNode(from, to) {
  for (const name of await readdir(target)) {
    if (/^node\.exe\.old\.\d+$/.test(name)) {
      // A client may still be using an earlier runtime. Retry on the next upgrade.
      await unlink(join(target, name)).catch(() => {});
    }
  }
  if (existsSync(to) && await identicalRuntime(from, to)) return;

  // Verify the replacement before moving the live executable out of the way.
  const staged = to + '.new.' + process.pid;
  try {
    await copyFile(from, staged);
    if (!await identicalRuntime(from, staged)) throw new Error('安装校验失败 node.exe');
    try {
      await rename(staged, to);
    } catch (err) {
      if (!isBusy(err) || !existsSync(to)) throw err;
      // NTFS permits renaming an image still mapped by a long-lived client MCP.
      let stamp = Date.now();
      while (existsSync(to + '.old.' + stamp)) stamp++;
      const previous = to + '.old.' + stamp;
      await rename(to, previous);
      try {
        await rename(staged, to);
      } catch (error) {
        await rename(previous, to);
        throw error;
      }
    }
  } finally {
    await rm(staged, { force: true }).catch(() => {});
  }
}

await mkdir(target, { recursive: true });
for (const file of files) {
  // Copy the executable first. Windows locks it while the tray is running.
  const from = join(web, file);
  const to = join(target, file);
  try {
    if (file === 'node.exe') {
      await installBundledNode(from, to);
      continue;
    }
    await copyFile(from, to);
  } catch (err) {
    if (file === 'node.exe' && isBusy(err)) {
      throw new Error('无法更新内置 node.exe，请检查安装目录权限或关闭占用该文件的客户端后重试。 Cannot replace the private node.exe. Check permissions or close clients using it and retry.', { cause: err });
    }
    if (file === 'SessionTree.exe' && isBusy(err)) {
      throw new Error(
        '请先从系统托盘退出 SessionTree，再重新安装。 Exit SessionTree from the tray and try again.',
        { cause: err },
      );
    }
    throw err;
  }
  if (!(await readFile(from)).equals(await readFile(to))) throw new Error('安装校验失败 ' + file);
}
if (existsSync(join(web, 'plugins'))) {
  const targetPlugins = join(target, 'plugins');
  // A client can hold a plugin directory open as its cwd even after node.exe was renamed.
  // Update templates in place and keep machine-specific Codex bindings out of the template.
  await cp(join(web, 'plugins'), targetPlugins, { recursive: true, force: true });
  await rm(join(targetPlugins, 'codex', '.mcp.json'), { force: true });
}
const node = bundled ? join(target, 'node.exe') : process.execPath;
const nodePath = join(target, 'node.path');
await writeFile(nodePath, node);
if ((await readFile(nodePath, 'utf8')) !== node) throw new Error('Failed to verify node.path');

if (!noShortcuts) {
  // Use the user's actual shell folders, including redirected desktops.
  execFileSync(
    shell,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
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
`,
    ],
    { windowsHide: true, stdio: 'inherit', env: { ...process.env, ST_TRAY_DIR: target } },
  );
  console.log('✓ Created desktop and Start menu shortcuts for SessionTree.');
}
console.log('✓ Installed Windows tray and verified', files.length + 1, 'files at', target);

if (setupTargets.length > 0) {
  const { runAgentSetup } = await import('../dist/agent-doctor.mjs');
  const setup = await runAgentSetup(
    { targets: setupTargets, migrateMarketplace: true },
    {
      appDataDir,
      assetsDir: target,
      pluginsSourceDir: join(target, 'plugins'),
    },
  );
  for (const agent of setupTargets) {
    const outcome = setup.results?.[agent];
    if (!outcome) continue;
    console.log(`${outcome.ok ? '✓' : '!'} ${agent}: ${outcome.message}`);
    const cleanMsg = String(outcome.message || '').replace(/[\r\n]+/g, ' ').trim();
    console.log(`SETUP_AGENT:${agent}:${outcome.ok ? '1' : '0'}:${cleanMsg}`);
  }
  console.log('SETUP_SUMMARY:' + JSON.stringify({
    ok: setup.ok,
    runtimeUsed: setup.runtimeUsed,
    results: setup.results,
  }));
}
