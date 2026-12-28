import {
  compressDiscussion,
  getCurrentSession,
  type AdapterCapabilities,
  type AgentAdapter,
  type CreateChildSessionRequest,
  type CreateChildSessionResult,
  type ExternalSessionInfo,
  type ForkSessionRequest,
  type NavigationGuide,
  type QuestionNode,
  type SessionLiveness,
  type SessionMetaPatch,
} from '@session-tree/core';
import {
  AntigravityConversationClient,
  ConversationServiceError,
} from './conversation-client.js';
import {
  resolveAntigravityEndpoint,
  type ResolveEndpointOptions,
} from './runtime-endpoint.js';

export interface AntigravityAdapterOptions extends ResolveEndpointOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function buildConversationUri(conversationId: string): string {
  return `conversation://${conversationId}`;
}

export class AntigravityAdapter implements AgentAdapter {
  readonly agentType = 'antigravity' as const;
  private readonly opts: AntigravityAdapterOptions;

  constructor(opts: AntigravityAdapterOptions = {}) {
    this.opts = opts;
  }

  getCapabilities(): AdapterCapabilities {
    return {
      canCreateSession: true,
      canForkSession: true,
      canAutoPromptNewSession: true,
      canUpdateSessionMeta: true,
      canDeepLinkInMarkdown: true,
      canSwitchSessionInPanel: true,
      canListSessions: true,
    };
  }

  private getClient(): AntigravityConversationClient | null {
    const ep = resolveAntigravityEndpoint(this.opts);
    if (!ep) return null;
    return new AntigravityConversationClient({
      lsAddress: ep.lsAddress,
      csrfToken: ep.csrfToken,
      fetchImpl: this.opts.fetchImpl,
      timeoutMs: this.opts.timeoutMs,
    });
  }

  getEndpointDiagnostic(): { available: boolean; source?: 'explicit' | 'env' | 'cache'; lsAddress?: string } {
    const ep = resolveAntigravityEndpoint(this.opts);
    if (!ep) return { available: false };
    return { available: true, source: ep.source, lsAddress: ep.lsAddress };
  }

  async isAvailable(): Promise<boolean> {
    return this.getClient() !== null;
  }

  async getSessionInfo(sessionId: string): Promise<ExternalSessionInfo | null> {
    const client = this.getClient();
    if (!client) return null;
    try {
      const conv = await client.getConversation(sessionId);
      return {
        sessionId: conv.id,
        projectId: conv.metadata?.projectId,
        environmentId: conv.metadata?.environmentId,
        title: conv.annotations?.title || conv.state?.summary,
        tags: conv.annotations?.tags ?? conv.metadata?.tags,
        groupId: conv.annotations?.conversationGroupId,
        runState: conv.state?.runState,
      };
    } catch {
      return null;
    }
  }

  /**
   * Checks whether a conversation still exists in Antigravity.
   * Returns 'deleted' ONLY on explicit HTTP 404 / code === 'not_found', never on network/auth errors.
   */
  async checkSessionLiveness(sessionId: string): Promise<SessionLiveness> {
    const trimmed = sessionId.trim();
    if (!trimmed) return 'unknown';
    const client = this.getClient();
    if (!client) return 'unknown';
    try {
      await client.getConversation(trimmed);
      return 'alive';
    } catch (err) {
      if (err instanceof ConversationServiceError && err.isNotFound) {
        return 'deleted';
      }
      return 'unknown';
    }
  }

  async summarizeSession(sessionId: string): Promise<string> {
    const client = this.getClient();
    if (!client) return '';
    return compressDiscussion(await client.getDiscussion(sessionId));
  }

  async forkSession(req: ForkSessionRequest): Promise<CreateChildSessionResult> {
    const client = this.getClient();
    if (!client) return { created: false, error: '未连接到 Antigravity，无法调用原生 Fork。' };
    try {
      const fork = await client.forkConversation(req.parentSessionId, req.initialPrompt);
      return this.finishChildSession(req, fork.newCascadeId,
        fork.newProjectId || req.projectId, fork.newEnvironmentId || req.environmentId);
    } catch (err) {
      return { created: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async createChildSession(req: CreateChildSessionRequest): Promise<CreateChildSessionResult> {
    const client = this.getClient();
    if (!client) {
      return {
        created: false,
        error:
          'Antigravity ConversationService endpoint credentials not found (ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN).',
      };
    }

    try {
      let projectId = req.projectId;
      let environmentId = req.environmentId;

      // Crucial: ConversationService.CreateConversation does NOT infer caller's project automatically.
      // Always inherit projectId & environmentId from the parent session if not explicitly provided.
      if (!projectId && req.parentSessionId) {
        const parentInfo = await this.getSessionInfo(req.parentSessionId);
        if (parentInfo) {
          projectId = parentInfo.projectId;
          environmentId = environmentId ?? parentInfo.environmentId;
        }
      }
      if (!projectId) {
        const env = this.opts.env ?? process.env;
        projectId = env.ANTIGRAVITY_PROJECT_ID?.trim() || undefined;
      }

      const created = await client.createConversation({
        ...(projectId ? { projectId } : {}),
        ...(environmentId ? { environmentId } : {}),
        title: req.title,
        tags: req.tags,
        ...(req.model ? { model: req.model } : {}),
        ...(req.initialPrompt ? { prompt: [{ text: req.initialPrompt }] } : {}),
      });

      return this.finishChildSession(req, created.id,
        created.metadata?.projectId ?? projectId, created.metadata?.environmentId ?? environmentId);
    } catch (err) {
      return {
        created: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async finishChildSession(
    req: CreateChildSessionRequest, sessionId: string, projectId?: string, environmentId?: string,
  ): Promise<CreateChildSessionResult> {
    // Annotation failures must never trigger another fork or first turn.
    await this.updateSessionMeta(sessionId, { title: req.title, tags: req.tags, groupId: req.groupId });
    return {
      created: true,
      session: {
        agentType: 'antigravity', sessionId, projectId, environmentId,
        openUri: buildConversationUri(sessionId), role: 'primary', status: 'active',
        titleSnapshot: req.title, boundAt: new Date().toISOString(),
      },
    };
  }

  async updateSessionMeta(sessionId: string, patch: SessionMetaPatch): Promise<boolean> {
    const client = this.getClient();
    if (!client) return false;
    try {
      await client.updateConversation({
        conversationId: sessionId,
        annotations: {
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.tags !== undefined && patch.tags.length > 0 ? { tags: patch.tags } : {}),
          ...(patch.groupId !== undefined ? { conversationGroupId: patch.groupId } : {}),
          ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
          ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  buildNavigationGuide(node: QuestionNode, labelPrefix = '进入对话'): NavigationGuide {
    const agySession = getCurrentSession(node, 'antigravity');
    if (agySession) {
      const openUri = agySession.openUri || buildConversationUri(agySession.sessionId);
      return {
        canDirectJump: true,
        openUri,
        markdownLink: `[${labelPrefix} [${node.displayCode}] ${node.title}](${openUri})`,
        fallbackHint: `如原会话已删除，可在任意新会话运行 \`/tree resume ${node.displayCode}\` 恢复完整脉络。`,
      };
    }

    return {
      canDirectJump: false,
      fallbackHint: `该节点尚未绑定 Antigravity 会话，请新建对话并运行 \`/tree attach ${node.displayCode}\` 或 \`/tree resume ${node.displayCode}\`。`,
    };
  }
}
