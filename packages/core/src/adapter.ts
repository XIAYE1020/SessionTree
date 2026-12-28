import { currentBinding, type AgentType, type QuestionNode, type SessionBinding } from './schema.js';

export interface AdapterCapabilities {
  canCreateSession: boolean;
  canForkSession: boolean;
  canAutoPromptNewSession: boolean;
  canUpdateSessionMeta: boolean;
  canDeepLinkInMarkdown: boolean;
  canSwitchSessionInPanel: boolean;
  canListSessions: boolean;
}

export interface ExternalSessionInfo {
  sessionId: string;
  projectId?: string;
  environmentId?: string;
  title?: string;
  tags?: string[];
  groupId?: string;
  runState?: string;
}

export interface CreateChildSessionRequest {
  /** A project hint for a fresh conversation. Only forkSession inherits chat history. */
  parentSessionId?: string;
  projectId?: string;
  environmentId?: string;
  title: string;
  tags: string[];
  groupId: string;
  initialPrompt?: string;
  model?: string;
}

export interface ForkSessionRequest extends CreateChildSessionRequest {
  parentSessionId: string;
}

export interface CreateChildSessionResult {
  created: boolean;
  session?: SessionBinding;
  error?: string;
}

export interface SessionMetaPatch {
  title?: string;
  tags?: string[];
  groupId?: string;
  archived?: boolean;
  pinned?: boolean;
}

export interface NavigationGuide {
  canDirectJump: boolean;
  openUri?: string;
  markdownLink?: string;
  cliCommand?: string;
  startPrompt?: string;
  fallbackHint: string;
}

export type SessionLiveness = 'alive' | 'deleted' | 'unknown';

export interface AgentAdapter {
  readonly agentType: AgentType;
  getCapabilities(): AdapterCapabilities;
  isAvailable(): Promise<boolean>;
  getSessionInfo(sessionId: string): Promise<ExternalSessionInfo | null>;
  /** Extract a short discussion summary from this exact binding for a cross-agent handoff. */
  summarizeSession?(sessionId: string): Promise<string>;
  checkSessionLiveness(sessionId: string): Promise<SessionLiveness>;
  createChildSession(req: CreateChildSessionRequest): Promise<CreateChildSessionResult>;
  /** Fork the specified parent in place and send only the new question to the child. */
  forkSession(req: ForkSessionRequest): Promise<CreateChildSessionResult>;
  updateSessionMeta(sessionId: string, patch: SessionMetaPatch): Promise<boolean>;
  buildNavigationGuide(node: QuestionNode, labelPrefix?: string, workspacePath?: string): NavigationGuide;
}

export function sessionOpenUri(agent: AgentType, sessionId: string): string | undefined {
  if (agent === 'antigravity' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(sessionId)) return `conversation://${sessionId}`;
  if (agent === 'codex' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(sessionId)) {
    return `codex://threads/${sessionId}`;
  }
  return undefined;
}

/**
 * Universal fallback adapter used when running in an unsupported agent
 * or when local host RPC credentials are unreachable.
 */
export class ManualFallbackAdapter implements AgentAdapter {
  readonly agentType: AgentType = 'manual';

  getCapabilities(): AdapterCapabilities {
    return {
      canCreateSession: false,
      canForkSession: false,
      canAutoPromptNewSession: false,
      canUpdateSessionMeta: false,
      canDeepLinkInMarkdown: false,
      canSwitchSessionInPanel: false,
      canListSessions: false,
    };
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async getSessionInfo(_sessionId: string): Promise<ExternalSessionInfo | null> {
    return null;
  }

  async checkSessionLiveness(_sessionId: string): Promise<SessionLiveness> {
    return 'unknown';
  }

  async createChildSession(_req: CreateChildSessionRequest): Promise<CreateChildSessionResult> {
    return {
      created: false,
      error: 'Active agent adapter does not support programmatic session creation; using context replay fallback.',
    };
  }

  async forkSession(_req: ForkSessionRequest): Promise<CreateChildSessionResult> {
    return { created: false, error: '当前 Agent 不支持自动调用原生 Fork。' };
  }

  async updateSessionMeta(_sessionId: string, _patch: SessionMetaPatch): Promise<boolean> {
    return false;
  }

  buildNavigationGuide(node: QuestionNode, labelPrefix = '进入对话'): NavigationGuide {
    const latest = currentBinding(node.sessions);
    if (latest?.openUri) {
      return {
        canDirectJump: true,
        openUri: latest.openUri,
        markdownLink: `[${labelPrefix} [${node.displayCode}]](${latest.openUri})`,
        fallbackHint: `也可在新对话中使用 /tree resume ${node.displayCode} 重放上下文续接。`,
      };
    }
    return {
      canDirectJump: false,
      fallbackHint: `请新建一个对话并执行 \`/tree attach ${node.displayCode}\`（或粘贴系统生成的续接上下文 Prompt）。`,
    };
  }
}
