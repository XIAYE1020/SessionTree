import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sessionOpenUri } from '@session-tree/core';
import { requestPanelSwitch } from '@session-tree/adapter-antigravity';

const run = promisify(execFile);
export type Desktop = 'antigravity' | 'codex';
export type Navigation = { status: 'accepted' | 'pending' | 'failed'; message: string };

// The browser only supplies a node ID. Derive the exact URI here from its
// validated, stored session ID and never run arbitrary commands or URLs.
export async function switchDesktop(agent: Desktop, id: string): Promise<Navigation> {
  const win = process.platform === 'win32';
  const options = { windowsHide: true, timeout: 5000 };
  const ps = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command'];
  if (agent === 'codex') {
    const uri = sessionOpenUri('codex', id);
    if (!uri) throw new Error('无效的 Codex 线程 ID。');
    if (win) {
      await run('powershell.exe', [...ps, "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:ST_THREAD_URI"],
        { ...options, env: { ...process.env, ST_THREAD_URI: uri } });
    } else {
      await run(process.platform === 'darwin' ? 'open' : 'xdg-open', [uri], options);
    }
    return { status: 'accepted', message: '已请求 Codex 桌面端打开对话。' };
  }
  const bringForward = win
    ? run('powershell.exe', [...ps,
      "$p=Get-Process -Name Antigravity -ErrorAction SilentlyContinue | Where-Object MainWindowHandle | Select-Object -First 1; if($p) { (New-Object -ComObject WScript.Shell).AppActivate($p.Id) }",
    ], options)
    : process.platform === 'darwin' ? run('open', ['-a', 'Antigravity'], options) : null;
  const [status] = await Promise.all([requestPanelSwitch(id), bringForward?.catch(() => {})]);
  if (status === 'accepted') return { status, message: 'Antigravity 面板已响应切换请求。' };
  return { status, message: status === 'pending'
    ? '请在发起跳转后 45 秒内打开 Antigravity 的 SessionTree 面板，或稍后点“打开 Antigravity”。'
    : '面板未确认切换。请在 Antigravity 打开 SessionTree 面板后重试。' };
}
