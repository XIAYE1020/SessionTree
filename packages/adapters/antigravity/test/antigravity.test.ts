import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SessionTreeStore,
  addRootNode,
  branchChildNode,
  createEmptyTree,
  resolveOrParkNode,
} from '@session-tree/core';
import {
  AntigravityAdapter,
  processAntigravityHook,
} from '../src/index.js';

describe('@session-tree/adapter-antigravity', () => {
  it('inherits parent projectId when creating child conversation and assigns groupId', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });

      if (url.endsWith('/GetConversation')) {
        // Matches live Phase 0 response shape (unwrapped top-level Conversation)
        return new Response(
          JSON.stringify({
            id: 'parent-conv-1',
            metadata: { projectId: 'proj-abc-123', environmentId: 'env-main' },
            annotations: { title: '[1] Root Question' },
            state: { runState: 'RUN_STATE_RUNNING' },
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/CreateConversation')) {
        // Matches live Phase 0 response shape (wrapped in { conversation })
        return new Response(
          JSON.stringify({
            conversation: {
              id: 'child-conv-101',
              metadata: {
                projectId: (body as { projectId?: string }).projectId,
                tags: (body as { tags?: string[] }).tags,
              },
              annotations: { title: (body as { title?: string }).title },
              state: { runState: 'RUN_STATE_RUNNING' },
            },
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/UpdateConversation')) {
        return new Response(
          JSON.stringify({
            id: 'child-conv-101',
            annotations: (body as { annotations?: unknown }).annotations,
          }),
          { status: 200 },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const adapter = new AntigravityAdapter({
      lsAddress: 'localhost:61774',
      csrfToken: 'test-csrf-token',
      fetchImpl: mockFetch,
    });

    const result = await adapter.createChildSession({
      parentSessionId: 'parent-conv-1',
      title: '[1.1] 子问题测试',
      tags: ['session-tree', 'st-tree:st_01', 'st-node:1.1'],
      groupId: 'st_01',
      initialPrompt: '请分析子问题 1.1',
    });

    expect(result.created).toBe(true);
    expect(result.session?.sessionId).toBe('child-conv-101');
    expect(result.session?.projectId).toBe('proj-abc-123');
    expect(result.session?.openUri).toBe('conversation://child-conv-101');

    // Verify GetConversation -> CreateConversation -> UpdateConversation call chain
    expect(calls).toHaveLength(3);
    expect(calls[1]?.body).toMatchObject({
      projectId: 'proj-abc-123',
      environmentId: 'env-main',
      title: '[1.1] 子问题测试',
      prompt: [{ text: '请分析子问题 1.1' }],
    });
    expect(calls[2]?.body).toMatchObject({
      conversationId: 'child-conv-101',
      annotations: {
        conversationGroupId: 'st_01',
      },
    });
  });

  it('runs SessionStart and PreInvocation hooks to sync child conclusions exactly once', async () => {
    const tmpWorkspace = await mkdtemp(join(tmpdir(), 'st-hook-test-'));
    const tmpPluginData = await mkdtemp(join(tmpdir(), 'st-pdata-test-'));

    try {
      const store = new SessionTreeStore(tmpWorkspace);
      let doc = createEmptyTree('算子学习泛化界研究');
      const root = addRootNode(doc, {
        title: '主问题',
        question: 'Fourier Neural Operator 离散化不变误差界',
        session: {
          agentType: 'antigravity',
          sessionId: 'conv-parent',
          openUri: 'conversation://conv-parent',
          role: 'primary',
          status: 'active',
          boundAt: '2026-12-25T01:00:00.000Z',
        },
      });
      doc = root.doc;

      const child = branchChildNode(doc, {
        parentId: root.node.id,
        title: '截断模态混叠误差',
        question: '高频截断混叠项在 Sobolev 空间 H^s 下的衰减率',
        contextSummary: '输入场具有 s >= 2 光滑度。',
        session: {
          agentType: 'antigravity',
          sessionId: 'conv-child',
          openUri: 'conversation://conv-child',
          role: 'primary',
          status: 'active',
          boundAt: '2026-12-25T01:05:00.000Z',
        },
      });
      doc = child.doc;
      await store.save(doc);

      // 1. SessionStart on child conversation injects node identity & context
      const startOut = await processAntigravityHook(
        {
          hookEventName: 'SessionStart',
          conversationId: 'conv-child',
          workspacePaths: [tmpWorkspace],
        },
        {
          pluginDataDir: tmpPluginData,
          env: {
            ANTIGRAVITY_LS_ADDRESS: 'localhost:61774',
            ANTIGRAVITY_CSRF_TOKEN: 'cached-token-xyz',
          },
        },
      );
      expect('injectSteps' in startOut).toBe(true);
      if ('injectSteps' in startOut) {
        expect(startOut.injectSteps[0]?.systemMessage.systemMessage).toContain('[1.1] 截断模态混叠误差');
      }

      // Also verify cached endpoint was persisted for MCP server fallback!
      const fallbackAdapter = new AntigravityAdapter({
        pluginDataDir: tmpPluginData,
        env: {},
      });
      expect(fallbackAdapter.getEndpointDiagnostic()).toEqual({
        available: true,
        source: 'cache',
        lsAddress: 'localhost:61774',
      });

      // 2. Child resolves node [1.1]
      await store.transact((curr) => {
        const res = resolveOrParkNode(curr!, {
          nodeId: child.node.id,
          status: 'resolved',
          conclusionSummary: '当 s > d/2 时混叠误差以 O(N^{-s}) 代数阶衰减。',
        });
        return { doc: res.doc, result: res.node };
      });

      // 3. Parent conversation receives PreInvocation (invocationNum = 1 -> ignored mid-turn)
      const midTurn = await processAntigravityHook({
        hookEventName: 'PreInvocation',
        invocationNum: 1,
        conversationId: 'conv-parent',
        workspacePaths: [tmpWorkspace],
      });
      expect(midTurn).toEqual({});

      // 4. Parent conversation receives PreInvocation at turn start (invocationNum = 0) -> injects conclusion!
      const firstParentTurn = await processAntigravityHook({
        hookEventName: 'PreInvocation',
        invocationNum: 0,
        conversationId: 'conv-parent',
        workspacePaths: [tmpWorkspace],
      });
      expect('injectSteps' in firstParentTurn).toBe(true);
      if ('injectSteps' in firstParentTurn) {
        expect(firstParentTurn.injectSteps[0]?.systemMessage.systemMessage).toContain('O(N^{-s})');
      }

      // 5. Next parent turn -> already synced, returns empty {}!
      const secondParentTurn = await processAntigravityHook({
        hookEventName: 'PreInvocation',
        invocationNum: 0,
        conversationId: 'conv-parent',
        workspacePaths: [tmpWorkspace],
      });
      expect(secondParentTurn).toEqual({});
    } finally {
      await rm(tmpWorkspace, { recursive: true, force: true });
      await rm(tmpPluginData, { recursive: true, force: true });
    }
  });

  it('distinguishes deleted (404 not_found) conversations from transient 500 errors', async () => {
    const mockFetch: typeof fetch = async (_input, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.conversationId === 'alive-id') {
        return new Response(JSON.stringify({ id: 'alive-id' }), { status: 200 });
      }
      if (body.conversationId === 'deleted-id') {
        return new Response(
          JSON.stringify({ code: 'not_found', message: 'conversation not found' }),
          { status: 404 },
        );
      }
      return new Response('Internal Server Error', { status: 500 });
    };

    const adapter = new AntigravityAdapter({
      lsAddress: 'localhost:61774',
      csrfToken: 'csrf',
      fetchImpl: mockFetch,
    });

    expect(await adapter.checkSessionLiveness('alive-id')).toBe('alive');
    expect(await adapter.checkSessionLiveness('deleted-id')).toBe('deleted');
    expect(await adapter.checkSessionLiveness('flaky-id')).toBe('unknown');
  });
});
