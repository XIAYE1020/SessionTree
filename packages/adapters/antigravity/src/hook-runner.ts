import {
  SessionTreeStore,
  getAncestorChain,
  statusLabel,
} from '@session-tree/core';
import { persistRuntimeEndpointFromEnv } from './runtime-endpoint.js';
import { recordWorkspaceContext, resolveActiveWorkspace } from './workspace-registry.js';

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

  const conversationId = input.conversationId?.trim();
  if (!conversationId || (input.hookEventName === 'PreInvocation' && (input.invocationNum ?? 0) !== 0)) {
    return {};
  }

  const workspaceUris = (input.workspacePaths ?? []).filter(path => path.trim());
  if (input.cwd?.trim()) workspaceUris.push(input.cwd.trim());
  const { workspacePath, binding } = await resolveActiveWorkspace({
    workspaceUris, conversationId, pluginDataDir: opts.pluginDataDir,
  });
  if (!binding || !workspacePath) {
    // A fresh conversation can start in scratch before the web server commits
    // the binding. Discover the folder without overriding the real conversation.
    if (workspaceUris[0]) {
      await recordWorkspaceContext({ workspacePath: workspaceUris[0], pluginDataDir: opts.pluginDataDir });
    }
    return {};
  }
  const { doc, node } = binding;

  if (input.hookEventName === 'SessionStart') {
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
    const store = new SessionTreeStore(workspacePath);
    const synced = await store.consumeChildConclusions(doc, node.id, conversationId);
    if (!synced.children.length) return {};
    const parent = synced.doc.nodes[node.id]!;

    const lines: string[] = [
      `[SessionTree 子问题最新进展自动同步 — 当前父节点 [${parent.displayCode}] ${parent.title}]`,
      `以下下属子问题在独立对话中已沉淀新结论，请直接结合这些结论继续主线讨论：`,
    ];
    for (const child of synced.children) {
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
