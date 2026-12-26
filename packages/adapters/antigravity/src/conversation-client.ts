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

  constructor(method: string, status: number, rawBody: string, connectCode?: string) {
    super(`ConversationService.${method} failed (${status}): ${rawBody}`);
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
    const url = `http://${this.lsAddress}/product.v1.ConversationService/${method}`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': this.csrfToken,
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
      throw new ConversationServiceError(method, res.status, text, connectCode);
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
