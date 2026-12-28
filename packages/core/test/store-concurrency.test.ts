import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SessionTreeStore,
  addRootNode,
  branchChildNode,
  createEmptyTree,
  renderTreeMarkdown,
  updateNode,
} from '../src/index.js';

describe('SessionTreeStore concurrent writers', () => {
  let workspace: string;
  let store: SessionTreeStore;
  let nodeId: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'st-store-'));
    store = new SessionTreeStore(workspace);
    const root = addRootNode(createEmptyTree('Research'), { title: 'Root', question: 'Why?' });
    nodeId = root.node.id;
    await store.save(root.doc);
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('preserves a note and a conclusion written by overlapping store instances', async () => {
    const other = new SessionTreeStore(workspace);
    await Promise.all([
      store.transact(async (current) => {
        await delay(60);
        const { doc } = updateNode(current!, { nodeId, conclusionSummary: 'Found it' });
        return { doc, result: true };
      }),
      other.transact((current) => {
        const { doc } = updateNode(current!, { nodeId, appendNotes: ['Check this'] });
        return { doc, result: true };
      }),
    ]);

    const saved = (await store.load())!;
    expect(saved.nodes[nodeId]).toMatchObject({ notes: ['Check this'], conclusionSummary: 'Found it' });
    expect(saved.revision).toBe(3);
    expect(await readFile(store.markdownPath, 'utf8')).toBe(renderTreeMarkdown(saved));
  });

  it('releases the lock on failure and refuses an outdated whole-tree save', async () => {
    const old = (await store.load())!;
    const failed = store.transact(async () => {
      throw new Error('cancelled');
    });
    const queued = store.transact((current) => {
      const { doc } = updateNode(current!, { nodeId, appendNotes: ['Keep me'] });
      return { doc, result: true };
    });
    await expect(failed).rejects.toThrow('cancelled');
    await expect(queued).resolves.toBe(true);
    const stale = updateNode(old, { nodeId, conclusionSummary: 'From an older snapshot' });
    await expect(new SessionTreeStore(workspace).save(stale.doc)).rejects.toThrow(/conflict/i);
    expect((await store.load())!.nodes[nodeId]!.notes).toEqual(['Keep me']);
  });

  it('rejects a nested write instead of waiting on its own lock', async () => {
    const second = new SessionTreeStore(workspace);
    await expect(store.transact(async (current) => {
      await second.save(current!);
      return { doc: current, result: true };
    })).rejects.toThrow(/cannot nest/i);
    expect((await readdir(store.dirPath)).sort()).toEqual(['TREE.md', 'tree.json']);
  });

  it('permits a whole-tree replacement only when the supplied snapshot still matches', async () => {
    const base = (await store.load())!;
    const edit = updateNode(base, { nodeId, appendNotes: ['New'] });
    await store.save(edit.doc, base);
    await expect(store.save(base, base)).rejects.toThrow(/conflict/i);
    expect((await store.load())!.nodes[nodeId]!.notes).toEqual(['New']);
  });

  it('acknowledges the latest conclusion once even if two consumers saw an older version', async () => {
    const snapshot = await store.transact((current) => {
      const child = branchChildNode(current!, {
        parentId: nodeId, title: 'Child', question: 'How?', contextSummary: '',
      });
      const { doc } = updateNode(child.doc, { nodeId: child.node.id, conclusionSummary: 'First' });
      return { doc, result: doc };
    });
    const childId = snapshot.nodes[nodeId]!.childIds[0]!;
    const revised = await store.transact((current) => {
      const { doc } = updateNode(current!, { nodeId: childId, conclusionSummary: 'Revised' });
      return { doc, result: doc };
    });
    const consumers = await Promise.all([
      store.consumeChildConclusions(snapshot, nodeId),
      new SessionTreeStore(workspace).consumeChildConclusions(snapshot, nodeId),
    ]);
    const delivered = consumers.flatMap((result) => result.children);
    expect(delivered.map((child) => child.conclusionSummary)).toEqual(['Revised']);
    const saved = (await store.load())!;
    expect(saved.nodes[childId]!.lastSyncedToParentRevision).toBe(delivered[0]!.lastChangedRevision);
    // The sync marker changed but the tree revision did not.
    const stale = updateNode(revised, { nodeId, appendNotes: ['Old snapshot'] });
    await expect(store.save(stale.doc, revised)).rejects.toThrow(/conflict/i);
  });

  it('recovers after a writer exits and serializes independent Node processes', async () => {
    // Exercise the actual store in separate runtimes, without relying on a previous plugin build.
    const bundle = join(workspace, 'core.cjs');
    await build({
      entryPoints: [fileURLToPath(new URL('../src/index.ts', import.meta.url))],
      outfile: bundle,
      platform: 'node',
      format: 'cjs',
      bundle: true,
    });
    const writer = `
      const [bundle, workspace, label] = process.argv.slice(1);
      const { SessionTreeStore, updateNode } = require(bundle);
      const store = new SessionTreeStore(workspace);
      async function run() {
        for (let i = 0; i < 4; i++) {
          await store.transact(async current => {
            if (label === 'crash') process.exit(23);
            await new Promise(resolve => setTimeout(resolve, 15));
            const { doc } = updateNode(current, {
              nodeId: current.rootIds[0], appendNotes: [label + i],
            });
            return { doc, result: true };
          });
        }
      }
      run().catch(err => { console.error(err); process.exitCode = 1; });
    `;
    const run = (label: string) => promisify(execFile)(
      process.execPath, ['-e', writer, bundle, workspace, label], { timeout: 12_000 },
    );
    await expect(run('crash')).rejects.toMatchObject({ code: 23 });
    const labels = ['mcp', 'sidecar', 'hook', 'codex'];
    await Promise.all(labels.map(run));

    const saved = (await store.load())!;
    expect([...saved.nodes[nodeId]!.notes].sort()).toEqual(
      labels.flatMap((label) => [0, 1, 2, 3].map((i) => label + i)).sort(),
    );
    expect(saved.revision).toBe(1 + 4 * labels.length);
    expect(await readFile(store.markdownPath, 'utf8')).toBe(renderTreeMarkdown(saved));
    expect((await readdir(store.dirPath)).sort()).toEqual(['TREE.md', 'tree.json']);
  }, 20_000);
});
