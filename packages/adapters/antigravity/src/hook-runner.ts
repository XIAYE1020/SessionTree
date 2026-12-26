import {
  SessionTreeStore,
  collectUnsyncedChildConclusions,
  findNodeBySessionId,
  getAncestorChain,
  markChildrenSyncedToParent,
  statusLabel,
} from '@session-tree/core';
import { persistRuntimeEndpointFromEnv } from './runtime-endpoint.js';
import { recordWorkspaceContext } from './workspace-registry.js';

export interface AntigravityHookInput {
  conversationId?: string;
  workspacePaths?: string[];
  cwd?: string;
  hookEventName?: string;
  invocationNum?: number;
  initialNumSteps?: number;
}

export interface HookSystemStep {
  systemMessage: {
    systemMessage: string;
  };
}

/**
 * Strict protojson-compatible hook output shapes for Antigravity hooks.json:
 * - Empty `{}` when nothing needs to be injected
 * - `{ injectSteps: [...] }` for SessionStart
 * - `{ injectSteps: [...], terminationBehavior: "" }` for PreInvocation
 */
export type AntigravityHookOutput =
  | Record<string, never>
  | { injectSteps: HookSystemStep[] }
  | { injectSteps: HookSystemStep[]; terminationBehavior: string };

export interface RunHookOptions {
  pluginDataDir?: string;
  env?: NodeJS.ProcessEnv;
}

export async function processAntigravityHook(
  input: AntigravityHookInput,
  opts: RunHookOptions = {},
): Promise<AntigravityHookOutput> {
  // Opportunistically refresh cached LS endpoint credentials if present in hook env
  await persistRuntimeEndpointFromEnv(opts.pluginDataDir, opts.env);

  const workspacePath = input.workspacePaths?.[0]?.trim() || input.cwd?.trim();
  const conversationId = input.conversationId?.trim();
  if (!workspacePath || !conversationId) {
    return {};
  }

  // Record conversation -> workspace mapping immediately so the Sidecar panel
  // always knows which workspace is active even before a tree is created.
  await recordWorkspaceContext({
    workspacePath,
    conversationId,
    pluginDataDir: opts.pluginDataDir,
  });

  const store = new SessionTreeStore(workspacePath);
  if (!store.exists()) {
    return {};
  }

  if (input.hookEventName === 'SessionStart') {
    const doc = await store.load();
    if (!doc) return {};
    const node = findNodeBySessionId(doc, conversationId);
    if (!node) return {};

    const ancestors = getAncestorChain(doc, node.id);
    const breadcrumb = [...ancestors, node]
      .map((n) => `[${n.displayCode}] ${n.title}`)
      .join(' → ');

    const lines: string[] = [
      `[SessionTree 已关联当前会话]`,
      `- 工作区路径: ${workspacePath}`,
      `- 当前会话 ID: ${conversationId}`,
      `- 当前绑定节点: [${node.displayCode}] ${node.title}（状态: ${statusLabel(node.status)}）`,
      `- 问题脉络: ${breadcrumb}`,
    ];
    if (node.contextSummary.trim()) {
      lines.push(`- 父问题继承背景: ${node.contextSummary}`);
    }
    lines.push(
      `- 协作提示: 遇到需要独立深挖的旁支问题可用 \`/subq <子问题>\` 分叉新对话；当前问题得出结论或决定搁置时用 \`/back\` 写回问题树并跳回父对话。`,
    );

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: lines.join('\n'),
          },
        },
      ],
    };
  }

  if (input.hookEventName === 'PreInvocation') {
    // Only check once at the beginning of a user turn (invocationNum === 0)
    if ((input.invocationNum ?? 0) !== 0) {
      return {};
    }

    const doc = await store.load();
    if (!doc) return {};
    const node = findNodeBySessionId(doc, conversationId);
    if (!node) return {};

    const unsynced = collectUnsyncedChildConclusions(doc, node.id);
    if (unsynced.length === 0) {
      return {};
    }

    // Mark synced immediately so we inject each child conclusion update only once
    await store.transact((latest) => {
      if (!latest) throw new Error('Tree disappeared during hook sync');
      const nextDoc = markChildrenSyncedToParent(
        latest,
        unsynced.map((c) => c.id),
      );
      return { doc: nextDoc, result: true };
    });

    const lines: string[] = [
      `[SessionTree 子问题最新进展自动同步 — 当前父节点 [${node.displayCode}] ${node.title}]`,
      `以下下属子问题在独立对话中已沉淀新结论，请直接结合这些结论继续主线讨论：`,
    ];
    for (const child of unsynced) {
      const refSuffix =
        child.references.length > 0
          ? `（关联产物: ${child.references.map((r) => r.path).join(', ')}）`
          : '';
      lines.push(
        `- **[${child.displayCode}] ${child.title}** [${statusLabel(child.status)}]: ${child.conclusionSummary}${refSuffix}`,
      );
    }

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: lines.join('\n'),
          },
        },
      ],
      terminationBehavior: '',
    };
  }

  return {};
}
