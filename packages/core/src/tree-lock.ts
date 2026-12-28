import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rmdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const HOST = createHash('sha256').update(hostname()).digest('hex').slice(0, 12);
const WAIT_MS = 8_000;
const writers = new Map<string, Promise<unknown>>();
const held = new AsyncLocalStorage<string>();

/** Queue local callers so only one per workspace contends for the filesystem lock. */
export async function withTreeWriteLock<T>(dir: string, write: () => Promise<T>): Promise<T> {
  if (held.getStore() === dir) throw new Error('Cannot nest writes to the same SessionTree.');
  const previous = writers.get(dir) ?? Promise.resolve();
  const run = () => held.run(dir, () => withProcessLock(dir, write));
  const next = previous.then(run, run);
  writers.set(dir, next);
  try {
    return await next;
  } finally {
    if (writers.get(dir) === next) writers.delete(dir);
  }
}

function hasCode(err: unknown, ...codes: string[]): boolean {
  return codes.includes((err as NodeJS.ErrnoException).code ?? '');
}

async function release(dir: string, owner?: string): Promise<void> {
  // Remove only this owner's marker. Never recursively remove the shared lock path.
  if (owner) {
    const marker = join(dir, owner);
    for (let attempt = 0; ; attempt++) {
      try {
        await rmdir(marker);
        break;
      } catch (err) {
        if (hasCode(err, 'ENOENT')) return;
        // Concurrent recovery can see a delete-pending marker on Windows.
        // Retry this exact nonce only, never a replacement writer's marker.
        if (attempt >= 4 || !hasCode(err, 'EPERM', 'EACCES', 'EBUSY')) throw err;
        await delay(10 * (attempt + 1));
      }
    }
  }
  try {
    await rmdir(dir);
  } catch (err) {
    // Another waiter can remove the empty directory first, or already own it.
    // Windows can report EPERM while the other removal is pending.
    if (!hasCode(err, 'ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM')) throw err;
  }
}

async function recoverAbandonedLock(dir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (err) {
    if (hasCode(err, 'ENOENT', 'EPERM')) return;
    throw err;
  }
  // An empty directory can only be left between the two steps of release().
  if (!entries.length) return release(dir);
  if (entries.length !== 1) return;
  const owner = entries[0]!;
  const match = /^([0-9a-f]{12})\.([1-9]\d*)\.[0-9a-f]{16}$/.exec(owner);
  if (!match || match[1] !== HOST) return;
  try {
    process.kill(Number(match[2]), 0); // Probe only. A slow live writer still owns the lock.
  } catch (err) {
    if (hasCode(err, 'ESRCH')) await release(dir, owner);
  }
}

/** Publish a non-empty directory atomically. rename cannot replace another
 * non-empty directory, and no other process ever sees a half-created lock. */
async function withProcessLock<T>(dir: string, write: () => Promise<T>): Promise<T> {
  const nonce = randomBytes(8).toString('hex');
  const owner = `${HOST}.${process.pid}.${nonce}`;
  const pending = join(dir, `.pending-${nonce}`);
  const lock = join(dir, 'tree.lock');
  await mkdir(join(pending, owner), { recursive: true });
  let acquired = false;
  try {
    const deadline = performance.now() + WAIT_MS;
    let nextOwnerCheck = 0;
    let backoff = 10;
    while (!acquired) {
      // Avoid expensive failed directory renames on Windows. Only rename grants ownership.
      if (!existsSync(lock)) {
        try {
          await rename(pending, lock);
          acquired = true;
          break;
        } catch (err) {
          if (!hasCode(err, 'EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY')) throw err;
        }
      }
      const now = performance.now();
      if (now >= deadline) throw new Error(`Timed out waiting for SessionTree write lock: ${lock}`);
      if (now >= nextOwnerCheck) {
        await recoverAbandonedLock(lock);
        nextOwnerCheck = now + 250;
      }
      await delay(backoff * (0.5 + Math.random()));
      backoff = Math.min(100, backoff * 2);
    }
    return await write();
  } finally {
    await release(acquired ? lock : pending, owner);
  }
}
