import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  addRootNode, bindSessionToNode, branchChildNode, collectUnsyncedChildConclusions,
  createEmptyTree, getCurrentSession, markSessionsDeleted, SessionTreeStore, updateNode,
} from '../src/index.js';

it('reads legacy v1 without writing it and preserves every binding, node field and current sync marker on edit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'session-history-'));
  try {
    const store = new SessionTreeStore(dir);
    const root = addRootNode(createEmptyTree('旧树'), { title: '题目', question: '内容' });
    const child = branchChildNode(root.doc, { parentId: root.node.id, title: '子问题', question: '检查', contextSummary: '' });
    await store.save(child.doc);
    const original = JSON.parse(await readFile(store.jsonPath, 'utf8'));
    const rootNode = original.nodes[root.node.id];
    rootNode.status = 'parked';
    rootNode.notes = ['旧记录'];
    rootNode.sessions = [
      { agentType: 'antigravity', sessionId: 'a', boundAt: '2026-10-01', projectId: 'p' },
      { agentType: 'codex', sessionId: 'b', status: 'active', boundAt: '2026-10-01', titleSnapshot: '旧标题' },
      { agentType: 'codex', sessionId: 'c', status: 'active', boundAt: '2026-09-02', role: 'continuation' },
      { agentType: 'antigravity', sessionId: 'd', status: 'deleted', boundAt: '2026-11-01', deletedAt: '2026-11-02' },
    ];
    const leaf = original.nodes[child.node.id];
    leaf.conclusionSummary = '已解决';
    leaf.lastSyncedByAgent = { codex: leaf.lastChangedRevision };
    const raw = JSON.stringify(original);
    await writeFile(store.jsonPath, raw);
    const loaded = (await store.load())!;
    const node = loaded.nodes[root.node.id]!;
    expect(await readFile(store.jsonPath, 'utf8')).toBe(raw);
    expect(getCurrentSession(node)?.sessionId).toBe('b');
    expect(getCurrentSession(node, 'antigravity')).toBeUndefined();
    expect(collectUnsyncedChildConclusions(loaded, node.id)).toEqual([]);
    const edited = updateNode(loaded, { nodeId: node.id, appendNotes: ['新增'] });
    await store.save(edited.doc, loaded);
    const saved = (await store.load())!;
    expect(saved.nodes[node.id]).toMatchObject({
      status: 'parked', notes: ['旧记录', '新增'], childIds: [leaf.id],
      sessions: [
        { status: 'historical', projectId: 'p' }, { status: 'active', titleSnapshot: '旧标题' },
        { status: 'historical', role: 'continuation' }, { status: 'deleted', deletedAt: '2026-11-02' },
      ],
    });
    const detached = markSessionsDeleted(saved, ['b'], undefined, 'codex').doc;
    expect(getCurrentSession(detached.nodes[node.id]!)).toBeUndefined();
    const continued = bindSessionToNode(detached, { nodeId: node.id, binding: { agentType: 'codex', sessionId: 'e' } });
    expect(collectUnsyncedChildConclusions(continued.doc, node.id)).toHaveLength(1);
    expect(continued.node.sessions).toHaveLength(5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
