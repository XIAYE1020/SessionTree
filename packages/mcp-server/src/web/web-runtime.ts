import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { withTreeWriteLock } from '@session-tree/core';
import release from '../../package.json' with { type: 'json' };
import {
  readWebRuntimeRecord,
  removeWebRuntimeRecord,
  removeWebRuntimeRecordSync,
  writeWebRuntimeRecord,
  type WebRuntimeRecord,
} from './app-data.js';

export function webIdentity(mode: NonNullable<WebRuntimeRecord['mode']>, version = release.version) {
  return { mode, version, pid: process.pid, startedAt: new Date().toISOString() };
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// No HTTP shutdown route. On Windows SIGTERM kills Node without draining requests.
export function daemonStopPath(dir: string, owner: Pick<WebRuntimeRecord, 'pid' | 'startedAt'>) {
  return join(dir, `web-daemon-${owner.pid}-${Date.parse(owner.startedAt)}.stop`);
}

/** Publish one discovery record. The tray outranks a daemon, and both outrank a manual server. */
export async function trackWebRuntime(
  server: Server, dir: string, port: number, identity: ReturnType<typeof webIdentity>,
) {
  const record = { ...identity, port };
  const lockDir = join(dir, '.web-runtime');
  const stopPath = daemonStopPath(dir, record);
  const shouldPublish = (current: WebRuntimeRecord | null) => {
    if (!server.listening) return false;
    if (!current || !isPidAlive(current.pid)) return true;
    if (current.pid === record.pid && current.port === port) {
      return current.mode !== record.mode || current.version !== record.version || current.startedAt !== record.startedAt;
    }
    if (record.mode === 'tray') return current.mode !== 'tray';
    return record.mode === 'daemon' && current.mode === 'foreground';
  };
  async function maintain() {
    if (record.mode === 'daemon' && existsSync(stopPath)) {
      if (server.listening) server.close();
      return;
    }
    // No disk writes on the normal heartbeat. Recheck under the process lock on a change.
    if (!shouldPublish(await readWebRuntimeRecord(dir))) return;
    await withTreeWriteLock(lockDir, async () => {
      if (shouldPublish(await readWebRuntimeRecord(dir))) await writeWebRuntimeRecord(dir, record);
    });
  }

  const cleanup = () => removeWebRuntimeRecordSync(dir, record.pid, port);
  let timer: NodeJS.Timeout | undefined;
  process.once('exit', cleanup);
  server.once('close', () => {
    clearInterval(timer);
    process.off('exit', cleanup);
    void withTreeWriteLock(lockDir, () => removeWebRuntimeRecord(dir, record.pid, port)).catch(cleanup);
  });
  try {
    await maintain();
  } catch (error) {
    if (server.listening) server.close();
    throw error;
  }
  if (server.listening && record.mode !== 'foreground') {
    timer = setInterval(() => void maintain().catch(() => { /* retry transient file errors */ }), 1000);
    timer.unref();
  }
}
