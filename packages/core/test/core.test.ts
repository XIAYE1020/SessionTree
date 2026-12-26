import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SessionTreeStore,
  addRootNode,
  bindSessionToNode,
  branchChildNode,
  buildNodeReplayPrompt,
  buildSubquestionBootstrapPrompt,
  collectUnsyncedChildConclusions,
  createEmptyTree,
  deleteNode,
  getLastKnownProjectContext,
  getLatestSession,
  hasDeletedSessionOnly,
  markChildrenSyncedToParent,
  markSessionsDeleted,
  renderChatTreeSummary,
  resolveNodeRef,
  resolveOrParkNode,
  updateNode,
} from '../src/index.js';

describe('@session-tree/core', () => {
  it('supports root creation, subquestion branching, resolution, and parent conclusion sync', () => {
    let doc = createEmptyTree('稀疏注意力 PDE 求解收敛性', '2026-12-25T00:00:00.000Z');
    const rootRes = addRootNode(doc, {
      title: '主问题：混合稀疏注意力收敛阶',
      question: '在长序列 PDE 自回归推进中，混合核注意力能否保持二阶收敛？',
      contextSummary: '考虑一维 Burgers 方程基准设定。',
      session: {
        agentType: 'antigravity',
        sessionId: 'conv-root-001',
        projectId: 'proj-001',
        openUri: 'conversation://conv-root-001',
        role: 'primary',
        status: 'active',
        boundAt: '2026-12-25T00:00:00.000Z',
      },
      now: '2026-12-25T00:00:00.000Z',
    });
    doc = rootRes.doc;
    expect(rootRes.node.displayCode).toBe('1');

    // Branch subquestion 1.1
    const sub1Res = branchChildNode(doc, {
      parentId: rootRes.node.id,
      title: '低秩截断误差时间步累积',
      question: '单步截断误差 ε 在 T 步推进后是线性增长还是指数放大？',
      contextSummary: '继承自 [1]：推进算子满足能量耗散不等式 ||A||_2 <= 1。',
      session: {
        agentType: 'antigravity',
        sessionId: 'conv-sub-101',
        projectId: 'proj-001',
        openUri: 'conversation://conv-sub-101',
        role: 'primary',
        status: 'active',
        boundAt: '2026-12-25T00:05:00.000Z',
      },
      now: '2026-12-25T00:05:00.000Z',
    });
    doc = sub1Res.doc;
    expect(sub1Res.node.displayCode).toBe('1.1');

    // Flexible lookup by "[1.1]", "1.1", or session ID
    expect(resolveNodeRef(doc, '[1.1]')?.id).toBe(sub1Res.node.id);
    expect(resolveNodeRef(doc, 'Q1.1')?.id).toBe(sub1Res.node.id);
    expect(resolveNodeRef(doc, undefined, 'conv-sub-101')?.id).toBe(sub1Res.node.id);

    // Bootstrap prompt contains breadcrumb & context
    const bootPrompt = buildSubquestionBootstrapPrompt(doc, sub1Res.node);
    expect(bootPrompt).toContain('[1] 主问题：混合稀疏注意力收敛阶 → [1.1] 低秩截断误差时间步累积');
    expect(bootPrompt).toContain('能量耗散不等式');

    // Resolve 1.1
    const resolved1 = resolveOrParkNode(doc, {
      nodeId: sub1Res.node.id,
      status: 'resolved',
      conclusionSummary: '在 ||A||_2 <= 1 条件下累积误差上界为 O(Tε)，不会指数爆炸。',
      references: [{ path: 'notes/lemma1.md', label: '引理 1 推导' }],
      now: '2026-12-25T00:20:00.000Z',
    });
    doc = resolved1.doc;
    expect(resolved1.node.status).toBe('resolved');
    expect(resolved1.parent?.id).toBe(rootRes.node.id);

    // Unsynced child conclusions detected for parent [1]
    const unsyncedBefore = collectUnsyncedChildConclusions(doc, rootRes.node.id);
    expect(unsyncedBefore).toHaveLength(1);
    expect(unsyncedBefore[0]?.displayCode).toBe('1.1');

    doc = markChildrenSyncedToParent(doc, [sub1Res.node.id], '2026-12-25T00:21:00.000Z');
    expect(collectUnsyncedChildConclusions(doc, rootRes.node.id)).toHaveLength(0);

    // If conclusion is revised later via updateNode, parent detects unsynced update again
    const revised = updateNode(doc, {
      nodeId: sub1Res.node.id,
      conclusionSummary: '在 ||A||_2 <= 1 - γ 强耗散条件下累积误差有一致常数上界 O(ε/γ)。',
      now: '2026-12-25T00:25:00.000Z',
    });
    doc = revised.doc;
    expect(collectUnsyncedChildConclusions(doc, rootRes.node.id)).toHaveLength(1);

    // Branch sibling 1.2 — bootstrap prompt should automatically include 1.1's conclusion!
    const sub2Res = branchChildNode(doc, {
      parentId: rootRes.node.id,
      title: '激波附近局部窗口宽度选择',
      question: '局部稠密窗口宽度 w 与网格尺度 h 应满足什么比例？',
      contextSummary: '全局低秩部分已由 [1.1] 保证稳定性，现聚焦激波高频残差。',
    });
    doc = sub2Res.doc;
    expect(sub2Res.node.displayCode).toBe('1.2');
    const boot2 = buildSubquestionBootstrapPrompt(doc, sub2Res.node);
    expect(boot2).toContain('相关兄弟子问题已有结论');
    expect(boot2).toContain('O(ε/γ)');

    // Bind continuation session from another agent (e.g. claude-code) and build replay prompt
    const bound2 = bindSessionToNode(doc, {
      nodeId: sub2Res.node.id,
      binding: {
        agentType: 'claude-code',
        sessionId: 'claude-sess-99',
      },
    });
    doc = bound2.doc;
    const replayRoot = buildNodeReplayPrompt(doc, doc.nodes[rootRes.node.id]!);
    expect(replayRoot).toContain('下属子问题进展与结论');
    expect(replayRoot).toContain('[1.1] 低秩截断误差时间步累积');

    // Chat tree summary highlights active session
    const chatMd = renderChatTreeSummary(doc, { highlightSessionId: 'conv-root-001' });
    expect(chatMd).toContain('👈 **当前会话**');
    expect(chatMd).toContain('conversation://conv-sub-101');
  });

  it('persists tree.json and renders TREE.md atomically on disk', async () => {
    const tmpWorkspace = await mkdtemp(join(tmpdir(), 'session-tree-test-'));
    try {
      const store = new SessionTreeStore(tmpWorkspace);
      expect(store.exists()).toBe(false);

      await store.transact((curr) => {
        const base = curr ?? createEmptyTree('测试课题树');
        const { doc, node } = addRootNode(base, {
          title: '根问题测试',
          question: '验证原子写入与 Markdown 同步生成',
        });
        return { doc, result: node };
      });

      expect(store.exists()).toBe(true);
      const loaded = await store.load();
      expect(loaded?.rootIds).toHaveLength(1);

      const mdContent = await readFile(store.markdownPath, 'utf8');
      expect(mdContent).toContain('# 🌳 科研问题树：测试课题树');
      expect(mdContent).toContain('[1] 根问题测试');
      expect(mdContent).toContain('## 节点详细档案');
    } finally {
      await rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('detaches deleted sessions while preserving node conclusions and supports deleting nodes', () => {
    let doc = createEmptyTree('会话删除同步测试');
    const r = addRootNode(doc, {
      title: '根问题',
      question: 'Root question',
      session: {
        agentType: 'antigravity',
        sessionId: 'conv-root',
        projectId: 'proj-keep-1',
        openUri: 'conversation://conv-root',
        role: 'primary',
        status: 'active',
        boundAt: '2026-12-25T00:00:00.000Z',
      },
    });
    doc = r.doc;

    const c1 = branchChildNode(doc, {
      parentId: r.node.id,
      title: '子问题 A',
      question: 'Child A question',
      contextSummary: 'ctx A',
      session: {
        agentType: 'antigravity',
        sessionId: 'conv-child-a',
        projectId: 'proj-keep-1',
        openUri: 'conversation://conv-child-a',
        role: 'primary',
        status: 'active',
        boundAt: '2026-12-25T00:01:00.000Z',
      },
    });
    doc = c1.doc;

    const resA = resolveOrParkNode(doc, {
      nodeId: c1.node.id,
      status: 'resolved',
      conclusionSummary: '重要推导结论不应随对话删除而丢失',
    });
    doc = resA.doc;

    // Simulate user deleting conv-child-a in Antigravity
    const detached = markSessionsDeleted(doc, ['conv-child-a'], '2026-12-25T00:10:00.000Z');
    doc = detached.doc;
    expect(detached.detachedCount).toBe(1);
    expect(detached.affectedNodeIds).toEqual([c1.node.id]);

    const nodeAAfter = doc.nodes[c1.node.id]!;
    expect(nodeAAfter.conclusionSummary).toBe('重要推导结论不应随对话删除而丢失');
    expect(getLatestSession(nodeAAfter)).toBeUndefined();
    expect(hasDeletedSessionOnly(nodeAAfter)).toBe(true);
    expect(getLastKnownProjectContext(doc, nodeAAfter).projectId).toBe('proj-keep-1');

    const md = renderChatTreeSummary(doc);
    expect(md).not.toContain('conversation://conv-child-a');
    expect(md).toContain('原对话已删除');

    // Delete node [1.1], then branch a new child -> should reuse continuous displayCode "1.1" (no gap!)
    const afterDel = deleteNode(doc, { nodeId: c1.node.id });
    doc = afterDel.doc;
    expect(doc.nodes[c1.node.id]).toBeUndefined();

    const c2 = branchChildNode(doc, {
      parentId: r.node.id,
      title: '子问题 B',
      question: 'Child B question',
      contextSummary: 'ctx B',
    });
    doc = c2.doc;
    expect(c2.node.displayCode).toBe('1.1');

    const c3 = branchChildNode(doc, {
      parentId: r.node.id,
      title: '子问题 C',
      question: 'Child C question',
      contextSummary: 'ctx C',
    });
    doc = c3.doc;
    expect(c3.node.displayCode).toBe('1.2');

    // Add grandchild [1.2.1] under [1.2], then delete [1.1] -> [1.2] shifts to [1.1] and [1.2.1] shifts to [1.1.1]
    const gc = branchChildNode(doc, {
      parentId: c3.node.id,
      title: '孙问题 C1',
      question: 'Grandchild question',
      contextSummary: 'ctx C1',
    });
    doc = gc.doc;
    expect(gc.node.displayCode).toBe('1.2.1');

    const delFirst = deleteNode(doc, { nodeId: c2.node.id });
    doc = delFirst.doc;
    expect(doc.nodes[c3.node.id]?.displayCode).toBe('1.1');
    expect(doc.nodes[gc.node.id]?.displayCode).toBe('1.1.1');

    // Next child added under [1] is now cleanly [1.2]
    const c4 = branchChildNode(doc, {
      parentId: r.node.id,
      title: '子问题 D',
      question: 'Child D question',
      contextSummary: 'ctx D',
    });
    expect(c4.node.displayCode).toBe('1.2');
  });
});
