import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';

const run = promisify(execFile);

async function withTray(test: (dir: string, exe: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'SessionTree tray '));
  const source = resolve('scripts/windows');
  const exe = join(dir, 'TrayMenuTests.exe');
  try {
    await run(join(process.env.SystemRoot!, 'Microsoft.NET/Framework/v4.0.30319/csc.exe'), [
      '/nologo', '/target:exe', '/main:TrayMenuTests', '/codepage:65001', '/reference:System.Windows.Forms.dll',
      '/reference:System.Drawing.dll', '/reference:Microsoft.CSharp.dll',
      '/win32icon:' + join(source, 'session-tree.ico'), '/out:' + exe,
      ...['SessionTree.cs', 'StartupShortcut.cs', 'TrayMenu.cs', 'test/TrayMenuTests.cs'].map(name => join(source, name)),
    ], { windowsHide: true, timeout: 15000 });
    await test(dir, exe);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  }
}

it.runIf(process.platform === 'win32')('toggles a background-only Windows login shortcut from the native menu', async () => {
  await withTray(async (dir, exe) => {
    await run(exe, [], { windowsHide: true, timeout: 10000 });
    const [off, on] = await Promise.all(['off.png', 'on.png'].map(file => readFile(join(dir, file))));
    expect(off.equals(on)).toBe(false);
  });
}, 30000);

it.runIf(process.platform === 'win32')('waits for outstanding work, reopens once and honours a second exit', async () => {
  await withTray(async (dir, exe) => {
    // Hold the child after stdin EOF, like a first turn still generating.
    await writeFile(join(dir, 'node.path'), process.execPath);
    await writeFile(join(dir, 'server.mjs'), `
      import { appendFileSync, existsSync } from 'node:fs';
      const id = existsSync('services.log') ? 2 : 1;
      appendFileSync('services.log', 'start' + id + '\\n');
      console.log('READY ' + (31000 + id));
      process.stdin.resume().on('end', () => {
        appendFileSync('services.log', 'stop' + id + '\\n');
        const timer = setInterval(() => {
          if (existsSync('done' + id)) clearInterval(timer);
        }, 30);
      });
      setTimeout(() => process.exit(1), 20000).unref();
    `);
    const key = randomUUID();
    const launch = (...args: string[]) => run(exe, [key, ...args], { cwd: dir, windowsHide: true, timeout: 18000 });
    const log = (name: string) => readFile(join(dir, name + '.log'), 'utf8').catch(() => '');
    const wait = (name: string, text: string) => vi.waitFor(async () => {
      expect((await log(name)).trim().split('\n').at(-1)).toContain(text);
    }, { interval: 40, timeout: 4000 });
    const finish = (id: number) => writeFile(join(dir, 'done' + id), '');
    const owner = launch('--background');
    try {
      await wait('status', '127.0.0.1:31001');
      await launch('--background');
      expect(await log('opens')).toBe('');
      await launch();
      await wait('opens', ':31001/');
      await launch('--exit');
      await wait('services', 'stop1');
      await launch();
      await wait('status', '重新打开');
      await launch();
      expect(await log('services')).toBe('start1\nstop1\n');
      await finish(1);
      await wait('opens', ':31002/');
      await launch('--exit');
      await wait('services', 'stop2');
      await launch();
      await wait('status', '重新打开');
      await launch('--exit');
      await wait('status', '正在退出');
      await finish(2);
      await owner;
      expect(await log('opens')).toBe('http://127.0.0.1:31001/\nhttp://127.0.0.1:31002/\n');
      expect(await log('services')).toBe('start1\nstop1\nstart2\nstop2\n');
    } finally {
      await Promise.all([finish(1), finish(2)]);
      await launch('--exit').catch(() => {});
      await owner.catch(() => {});
    }
  });
}, 40000);
