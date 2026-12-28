export interface AntigravityConversationMetadata {
  createTime?: string;
  projectId?: string;
  environmentId?: string;
  parentConversationId?: string;
  rootConversationId?: string;
  tags?: string[];
}

export interface AntigravityConversationAnnotations {
  title?: string;
  tags?: string[];
  archived?: boolean;
  pinned?: boolean;
  starred?: boolean;
  conversationGroupId?: string;
}

export interface AntigravityConversationState {
  summary?: string;
  runState?: string;
  updateTime?: string;
}

export interface AntigravityConversation {
  id: string;
  metadata?: AntigravityConversationMetadata;
  annotations?: AntigravityConversationAnnotations;
  state?: AntigravityConversationState;
}

export interface CreateConversationRpcRequest {
  projectId?: string;
  environmentId?: string;
  title?: string;
  tags?: string[];
  model?: string;
  prompt?: Array<{ text: string }>;
}

interface ForkConversationResponse {
  newCascadeId: string;
  newProjectId?: string;
  newEnvironmentId?: string;
}

export interface UpdateConversationRpcRequest {
  conversationId: string;
  annotations: AntigravityConversationAnnotations;
}

export interface ListConversationsRpcRequest {
  pageSize?: number;
  pageToken?: string;
  projectId?: string;
  parentConversationId?: string;
  tags?: string[];
  includeArchived?: boolean;
}

export interface ListConversationsRpcResponse {
  conversations?: AntigravityConversation[];
  nextPageToken?: string;
}

export interface ConversationClientOptions {
  lsAddress: string;
  csrfToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class ConversationServiceError extends Error {
  readonly status: number;
  readonly connectCode?: string;

  constructor(method: string, status: number, rawBody: string, connectCode?: string, service = 'ConversationService') {
    super(`${service}.${method} failed (${status}): ${rawBody}`);
    this.name = 'ConversationServiceError';
    this.status = status;
    this.connectCode = connectCode;
  }

  get isNotFound(): boolean {
    return this.status === 404 || this.connectCode === 'not_found';
  }
}

function unwrapConversation(raw: unknown): AntigravityConversation {
  if (raw && typeof raw === 'object' && 'conversation' in raw) {
    const inner = (raw as { conversation?: AntigravityConversation }).conversation;
    if (inner && typeof inner.id === 'string') {
      return inner;
    }
  }
  const direct = raw as AntigravityConversation;
  if (!direct || typeof direct.id !== 'string') {
    throw new Error('Invalid Conversation payload from ConversationService');
  }
  return direct;
}

export class AntigravityConversationClient {
  private readonly lsAddress: string;
  private readonly csrfToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: ConversationClientOptions) {
    this.lsAddress = opts.lsAddress.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    this.csrfToken = opts.csrfToken;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  private async call<TRes>(method: string, body: unknown): Promise<TRes> {
    const languageServer = method === 'ForkConversation' || method === 'GetCascadeTrajectory';
    const service = languageServer ? 'exa.language_server_pb.LanguageServerService' : 'product.v1.ConversationService';
    const url = `http://${this.lsAddress}/${service}/${method}`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        [languageServer ? 'x-codeium-csrf-token' : 'x-antigravity-csrf-token']: this.csrfToken,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const text = await res.text();
    if (!res.ok) {
      let connectCode: string | undefined;
      try {
        const parsedErr = JSON.parse(text) as { code?: string };
        if (typeof parsedErr?.code === 'string') {
          connectCode = parsedErr.code;
        }
      } catch {
        // ignore non-json error body
      }
      throw new ConversationServiceError(method, res.status, text, connectCode, service);
    }
    return (text ? JSON.parse(text) : {}) as TRes;
  }

  async getConversation(conversationId: string): Promise<AntigravityConversation> {
    const raw = await this.call<unknown>('GetConversation', { conversationId });
    return unwrapConversation(raw);
  }

  async createConversation(req: CreateConversationRpcRequest): Promise<AntigravityConversation> {
    const raw = await this.call<unknown>('CreateConversation', req);
    return unwrapConversation(raw);
  }

  async getDiscussion(cascadeId: string) {
    type Step = {
      userInput?: { userResponse?: string; items?: {text?: string}[] };
      plannerResponse?: { response?: string; modifiedResponse?: string };
    };
    const { trajectory } = await this.call<{ trajectory?: { steps?: Step[] } }>(
      'GetCascadeTrajectory', { cascadeId },
    );
    const messages: { user?: string; answer?: string }[] = [];
    for (const step of trajectory?.steps ?? []) {
      if (step.userInput) {
        messages.push({ user: step.userInput.userResponse || step.userInput.items?.map(i => i.text).join(' ') });
      } else if (step.plannerResponse) {
        messages.push({ answer: step.plannerResponse.modifiedResponse || step.plannerResponse.response });
      }
    }
    return messages;
  }

  async forkConversation(sourceCascadeId: string, question?: string): Promise<ForkConversationResponse> {
    // Match the conversation menu's "Fork in Current Folder" at the latest step.
    const fork = await this.call<ForkConversationResponse>('ForkConversation', {
      sourceCascadeId,
      forkAtStepIndex: -1,
      targetForkWorkspace: 'FORK_TARGET_CURRENT_WORKSPACE',
      ...(question ? { items: [{ text: question }] } : {}),
    });
    if (typeof fork.newCascadeId !== 'string' || !fork.newCascadeId.trim() || fork.newCascadeId === sourceCascadeId) {
      throw new Error('Antigravity 原生 Fork 未返回独立的子对话 ID。');
    }
    return fork;
  }

  async updateConversation(req: UpdateConversationRpcRequest): Promise<AntigravityConversation> {
    const raw = await this.call<unknown>('UpdateConversation', req);
    return unwrapConversation(raw);
  }

  async listConversations(
    req: ListConversationsRpcRequest = {},
  ): Promise<ListConversationsRpcResponse> {
    return this.call<ListConversationsRpcResponse>('ListConversations', req);
  }
}
