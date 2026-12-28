import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { resolveWindowsCodex } from '../src/cli.js';
import { CodexDesktopAdapter } from '../src/desktop.js';

describe('Codex startup outside the Codex shell', () => {
  const desktop = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1\\app\\resources\\codex.exe';
  const cli = 'D:\\CLI Tools\\codex.exe';
  const found = (file: string) => [desktop, cli].includes(file);

  it('finds the desktop package in the Antigravity environment without a CLI on PATH', async () => {
    const lookup = vi.fn(async () => desktop);
    const result = await resolveWindowsCodex({
      Path: 'C:\\Windows\\System32;C:\\Users\\Test\\AppData\\Local\\Microsoft\\WindowsApps',
    }, found, lookup);
    expect(result).toEqual({ file: desktop, args: [] });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('honors explicit, host and PATH executables before querying the Store', async () => {
    const lookup = vi.fn(async () => desktop);
    const env = { PATH: ';"D:\\CLI Tools";.', CODEX_APP_RUNTIME_CLI_PATH: desktop };
    expect((await resolveWindowsCodex({ ...env, SESSION_TREE_CODEX_PATH: cli }, found, lookup)).file).toBe(cli);
    expect((await resolveWindowsCodex(env, found, lookup)).file).toBe(desktop);
    expect((await resolveWindowsCodex({ ...env, CODEX_APP_RUNTIME_CLI_PATH: 'C:\\old\\codex.exe' }, found, lookup)).file).toBe(cli);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('uses the npm CLI entry point without passing a shell command', async () => {
    const script = 'C:\\My Tools\\node_modules\\@openai\\codex\\bin\\codex.js';
    const files = new Set(['C:\\My Tools\\codex.cmd', script]);
    const command = await resolveWindowsCodex({ Path: 'C:\\My Tools' }, file => files.has(file), async () => desktop);
    expect(command).toEqual({ file: process.execPath, args: [script] });
  });

  it('reports missing CLI separately from authentication errors', async () => {
    await expect(resolveWindowsCodex({ Path: '.' }, () => false, async () => undefined)).rejects.toThrow('找不到 Codex CLI');
    await expect(resolveWindowsCodex({ SESSION_TREE_CODEX_PATH: 'codex.cmd' }, found, async () => desktop))
      .rejects.toThrow('SESSION_TREE_CODEX_PATH');
    const adapter = new CodexDesktopAdapter(tmpdir(), () =>
      spawn(join(tmpdir(), randomUUID() + '.exe'), [], { windowsHide: true, stdio: 'pipe' }));
    await expect(adapter.createChildSession({ title: 'test', initialPrompt: 'test', tags: [], groupId: 'test' }))
      .rejects.toThrow('ENOENT');
  });
});
