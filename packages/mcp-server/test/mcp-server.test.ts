import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManualFallbackAdapter } from '@session-tree/core';
import { AntigravityAdapter } from '@session-tree/adapter-antigravity';
import { SessionTreeService } from '../src/index.js';

describe('@session-tree/mcp-server SessionTreeService', () => {
  it('completes full root -> branch subq -> resolve -> return to parent lifecycle with AntigravityAdapter', async () => {
    const tmpWorkspace = await mkdtemp(join(tmpdir(), 'st-service-test-'));
    try {
      let seq = 100;
      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (url.endsWith('/GetConversation')) {
          return new Response(
            JSON.stringify({
              id: body.conversationId,
              metadata: { projectId: 'proj-research-1' },
              annotations: { title: 'Initial Chat' },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/CreateConversation')) {
          seq += 1;
          return new Response(
            JSON.stringify({
              conversation: {
                id: `spawned-conv-${seq}`,
                metadata: { projectId: body.projectId, tags: body.tags },
                annotations: { title: body.title },
              },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/UpdateConversation')) {
          return new Response(
            JSON.stringify({ id: body.conversationId, annotations: body.annotations }),
            { status: 200 },
          );
        }
        return new Response('Not Found', { status: 404 });
      };

      const adapter = new AntigravityAdapter({
        lsAddress: 'localhost:61774',
        csrfToken: 'csrf-test',
        fetchImpl: mockFetch,
      });
      const service = new SessionTreeService(adapter);

      // 1. Create root bound to conv-main
      const rootOut = await service.createRoot({
        workspacePath: tmpWorkspace,
        title: '扩散模型采样步数下界',
        question: '在 KL 散度精度 ε 下，DDPM 确定性 ODE 采样的最少函数评估次数（NFE）下界是多少？',
        contextSummary: '目标分布满足对数 Sobolev 不等式（LSI）。',
        currentSessionId: 'conv-main',
      });
      expect(rootOut.markdown).toContain('[1]');

      // 2. Branch subquestion from conv-main (inferred without passing parentNodeRef!)
      const branchOut = await service.branchSubquestion({
        workspacePath: tmpWorkspace,
        currentSessionId: 'conv-main',
        title: '得分函数估计误差对离散化步长的耦合影响',
        question: '当 L2 得分估计误差为 δ 时，高阶 Runge-Kutta 离散化是否仍能提升阶数？',
        contextSummary: '主线假设目标分布满足 LSI 常数 C_LSI，已知精确得分下二阶格式需 O(d^{1/2}/ε^{1/2}) 步。',
      });
      expect(branchOut.markdown).toContain('conversation://spawned-conv-101');
      expect(branchOut.markdown).toContain('[1.1]');

      // 3. In child conversation spawned-conv-101, run /back (resolveNode)
      const resolveOut = await service.resolveNode({
        workspacePath: tmpWorkspace,
        currentSessionId: 'spawned-conv-101',
        status: 'resolved',
        conclusionSummary: '当 δ > h^2 时高阶格式退化为一阶受限于得分误差下界，最优步长应取 h ~ sqrt(δ)。',
        references: [{ path: 'proofs/score_coupling.md', label: '耦合误差推导' }],
      });
      expect(resolveOut.markdown).toContain('conversation://conv-main');
      expect(resolveOut.markdown).toContain('↩️ 点击回到父问题继续主线');

      // 4. Back in conv-main, calling getTree highlights active session and surfaces newly synced child conclusion
      const treeOut = await service.getTree({
        workspacePath: tmpWorkspace,
        currentSessionId: 'conv-main',
      });
      expect(treeOut.markdown).toContain('下属子问题最新沉淀结论');
      expect(treeOut.markdown).toContain('h ~ sqrt(δ)');
      expect(treeOut.markdown).toContain('👈 **当前会话**');

      // Verify TREE.md on disk
      const mdDisk = await readFile(join(tmpWorkspace, '.session-tree', 'TREE.md'), 'utf8');
      expect(mdDisk).toContain('🟢 **[1.1] 得分函数估计误差对离散化步长的耦合影响**');
      expect(mdDisk).toContain('../proofs/score_coupling.md');
    } finally {
      await rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('degrades gracefully with fallback bootstrapPrompt when adapter cannot create sessions', async () => {
    const tmpWorkspace = await mkdtemp(join(tmpdir(), 'st-fallback-test-'));
    try {
      const service = new SessionTreeService(new ManualFallbackAdapter());
      await service.createRoot({
        workspacePath: tmpWorkspace,
        title: 'Root Offline',
        question: 'Offline root question',
        currentSessionId: 'manual-1',
      });

      const branchOut = await service.branchSubquestion({
        workspacePath: tmpWorkspace,
        parentNodeRef: '1',
        title: 'Child Offline',
        question: 'Offline subquestion',
        contextSummary: 'Inherited offline context',
      });

      expect(branchOut.markdown).toContain('未能自动创建独立会话');
      expect(branchOut.markdown).toContain('/tree attach 1.1');
      expect(branchOut.markdown).toContain('Inherited offline context');
    } finally {
      await rm(tmpWorkspace, { recursive: true, force: true });
    }
  });

  it('auto-reconciles user-deleted conversations, supports one-click resume, and node deletion', async () => {
    const tmpWorkspace = await mkdtemp(join(tmpdir(), 'st-reconcile-test-'));
    try {
      const deletedConvIds = new Set<string>();
      let seq = 200;

      const mockFetch: typeof fetch = async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : {};

        if (url.endsWith('/GetConversation')) {
          if (deletedConvIds.has(body.conversationId)) {
            return new Response(
              JSON.stringify({ code: 'not_found', message: 'not_found' }),
              { status: 404 },
            );
          }
          return new Response(
            JSON.stringify({
              id: body.conversationId,
              metadata: { projectId: 'proj-reconcile-1' },
              annotations: { title: 'Chat' },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/CreateConversation')) {
          seq += 1;
          return new Response(
            JSON.stringify({
              conversation: {
                id: `conv-${seq}`,
                metadata: { projectId: body.projectId },
                annotations: { title: body.title },
              },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/UpdateConversation')) {
          return new Response(
            JSON.stringify({ id: body.conversationId, annotations: body.annotations }),
            { status: 200 },
          );
        }
        return new Response('Not Found', { status: 404 });
      };

      const adapter = new AntigravityAdapter({
        lsAddress: 'localhost:61774',
        csrfToken: 'csrf',
        fetchImpl: mockFetch,
      });
      const service = new SessionTreeService(adapter);

      await service.createRoot({
        workspacePath: tmpWorkspace,
        title: 'Root Keep',
        question: 'Main research thread',
        currentSessionId: 'conv-root-live',
      });

      await service.branchSubquestion({
        workspacePath: tmpWorkspace,
        currentSessionId: 'conv-root-live',
        title: 'Subquestion With Important Conclusion',
        question: 'Will conclusion survive conversation deletion?',
        contextSummary: 'Parent context',
      });

      await service.resolveNode({
        workspacePath: tmpWorkspace,
        currentSessionId: 'conv-201',
        status: 'resolved',
        conclusionSummary: 'Yes, conclusions always survive chat deletion!',
      });

      // User manually deletes conv-201 in Antigravity sidebar!
      deletedConvIds.add('conv-201');

      const treeAfterDelete = await service.getTree({
        workspacePath: tmpWorkspace,
        currentSessionId: 'conv-root-live',
      });
      expect(treeAfterDelete.markdown).toContain('检测到 1 个关联对话已被删除');
      expect(treeAfterDelete.markdown).toContain('原对话已删除');
      expect(treeAfterDelete.markdown).not.toContain('conversation://conv-201');
      expect(treeAfterDelete.markdown).toContain('Yes, conclusions always survive chat deletion!');

      // One-click resume creates a fresh continuation conversation (conv-202) inheriting projectId
      const resumed = await service.resumeNodeInNewSession({
        workspacePath: tmpWorkspace,
        nodeRef: '1.1',
      });
      expect(resumed.markdown).toContain('conversation://conv-202');

      // Manual node deletion from panel
      const delRes = await service.deleteTreeNode({
        workspacePath: tmpWorkspace,
        nodeRef: '1.1',
      });
      expect(delRes.markdown).toContain('已从问题树中移除节点 `[1.1]');

      // Native UI Fork: after deleting [1.1], new forked child cleanly takes continuous code [1.1]
      const nativeForkOut = await service.branchSubquestion({
        workspacePath: tmpWorkspace,
        currentSessionId: 'conv-root-live',
        existingChildSessionId: 'conv-native-fork-999',
        title: '原生 Fork 分叉出来的子对话',
        question: '验证原生 Fork 对话直接入树而不重复新建会话',
        contextSummary: '继承自父对话完整历史',
        spawnSession: false,
      });
      expect(nativeForkOut.markdown).toContain('[1.1]');
      expect(nativeForkOut.markdown).toContain('conv-native-fork-999');
    } finally {
      await rm(tmpWorkspace, { recursive: true, force: true });
    }
  });
});
