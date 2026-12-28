import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileAtomic } from '@session-tree/core';
import { resolveDefaultPluginDataDir } from './runtime-endpoint.js';

// A browser cannot access window.sidecar. Pass only a short-lived local
// conversation ID to the installed panel, never a URL, prompt or credentials.
const lifetime = 45_000;
const directory = (dataDir?: string) => join(resolveDefaultPluginDataDir(dataDir), 'web-switch');
const validKey = /^\d{13}-[0-9a-f-]{36}$/;
const validSession = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,160}$/;

export async function requestPanelSwitch(sessionId: string, dataDir?: string, waitMs = 4200) {
  if (!validSession.test(sessionId)) throw new Error('无效的 Antigravity 对话 ID。');
  const dir = directory(dataDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const key = `${Date.now()}-${randomUUID()}`;
  await writeFileAtomic(join(dir, key + '.new'), sessionId);
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    const ack = await readFile(join(dir, key + '.ack'), 'utf8').catch(() => '');
    if (ack) {
      await rm(join(dir, key + '.ack'), { force: true });
      return ack === 'ok' ? 'accepted' : 'failed';
    }
    await delay(120);
  }
  return 'pending';
}

export async function takePanelSwitch(dataDir?: string) {
  const dir = directory(dataDir);
  const files = await readdir(dir).catch(() => [] as string[]);
  let selected = '';
  for (const file of files.sort().reverse()) {
    const key = file.split('.')[0]!;
    if (!validKey.test(key)) continue;
    const expired = Date.now() - Number(key.slice(0, 13)) > lifetime;
    // Only the latest requested destination should take focus after reopening.
    if (expired || (file.endsWith('.new') && selected)) {
      await rm(join(dir, file), { force: true }).catch(() => {});
    } else if (file.endsWith('.new')) {
      selected = key;
    }
  }
  if (!selected) return null;
  const claimed = join(dir, selected + '.claimed');
  try {
    await rename(join(dir, selected + '.new'), claimed);
    const sessionId = await readFile(claimed, 'utf8');
    return validSession.test(sessionId) ? { key: selected, sessionId } : null;
  } catch {
    return null; // A second panel may have claimed it.
  }
}

export async function acknowledgePanelSwitch(key: string, accepted: boolean, dataDir?: string) {
  if (!validKey.test(key)) return;
  const dir = directory(dataDir);
  const claimed = join(dir, key + '.claimed');
  if (!await readFile(claimed, 'utf8').catch(() => '')) return;
  await writeFileAtomic(join(dir, key + '.ack'), accepted ? 'ok' : 'failed');
  await rm(claimed, { force: true });
}
