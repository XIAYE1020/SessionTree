import {
  SessionTreeStore,
  addRootNode,
  bindSessionToNode,
  branchChildNode,
  buildBoundNodePrompt,
  buildNodeReplayPrompt,
  buildHandoffSummary,
  sessionKey,
  buildSubquestionBootstrapPrompt,
  collectUnsyncedChildConclusions,
  computeTreeStats,
  createEmptyTree,
  deleteNode,
  findNodeBySessionId,
  formatNodeSessionTitle,
  getAncestorChain,
  getLastKnownProjectContext,
  getCurrentSession,
  isSessionActive,
  markSessionsDeleted,
  renderChatTreeSummary,
  renderTreeMarkdown,
  resolveNodeRef,
  resolveOrParkNode,
  sessionOpenUri,
  statusIcon,
  statusLabel,
  updateNode,
  type AgentAdapter,
  type AgentType,
  type NavigationGuide,
  type NodeArtifactRef,
  type NodeStatus,
  type QuestionNode,
  type RenumberedNodeInfo,
  type SessionBinding,
  type SessionTreeDocument,
} from '@session-tree/core';

export interface CreateRootParams {
  workspacePath: string;
  title: string;
  question: string;
  contextSummary?: string;
  treeTitle?: string;
  tags?: string[];
  currentSessionId?: string;
}

interface ConversationSource {
  workspacePath: string;
  expectedTreeId?: string;
  expectedSource?: string;
  callerAgent?: AgentType;
  currentSessionId?: string;
  contextSummary?: string;
  nodeOnly?: boolean;
}

export interface BranchSubquestionParams extends ConversationSource {
  parentNodeRef?: string;
  /**
   * When set (e.g. when a conversation was already created via Antigravity's native UI Fork button),
   * binds this existing conversation directly to the new child node instead of spawning a new session.
   */
  existingChildSessionId?: string;
  title: string;
  question: string;
  /** The panel can keep the draft open for retry instead of saving an unbound node. */
  requireSession?: boolean;
  tags?: string[];
  spawnSession?: boolean;
  autoSendPrompt?: boolean;
  model?: string;
}

export interface ResolveNodeParams {
  workspacePath: string;
  nodeRef?: string;
  currentSessionId?: string;
  status: 'resolved' | 'parked';
  conclusionSummary: string;
  references?: NodeArtifactRef[];
  appendNotes?: string[];
  archiveSession?: boolean;
}

export interface GetTreeParams {
  workspacePath: string;
  currentSessionId?: string;
  rootNodeRef?: string;
  detailed?: boolean;
}

export interface GetNodeContextParams {
  workspacePath: string;
  nodeRef?: string;
  currentSessionId?: string;
  markChildrenSynced?: boolean;
}

export interface BindSessionParams {
  workspacePath: string;
  nodeRef: string;
  sessionId: string;
  agentType?: AgentType;
  role?: 'primary' | 'continuation';
}

export interface UpdateNodeParams {
  expectedTreeId?: string;
  expectedUpdatedAt?: string;
  workspacePath: string;
  nodeRef?: string;
  currentSessionId?: string;
  title?: string;
  question?: string;
  status?: NodeStatus;
  contextSummary?: string;
  conclusionSummary?: string;
  appendNotes?: string[];
  references?: NodeArtifactRef[];
  tags?: string[];
}

export interface DeleteNodeParams {
  expectedTreeId?: string;
  expectedRevision?: number;
  workspacePath: string;
  nodeRef: string;
}

export interface ResumeNodeSessionParams extends ConversationSource {
  nodeRef: string;
  contextSessionId?: string;
  switchAgent?: boolean;
  autoSendPrompt?: boolean;
  model?: string;
}

export interface ReconcileSessionsResult {
  changed: boolean;
  detachedSessionIds: string[];
  affectedNodeIds: string[];
  doc: SessionTreeDocument | null;
}

export interface SessionTreeServiceOptions {
  sourceAdapter?: (agent: AgentType, workspace: string) => AgentAdapter | undefined;
  onWorkspaceActivity?: (info: {
    workspacePath: string;
    conversationId?: string;
    projectId?: string;
  }) => Promise<void> | void;
}

export interface ServiceResult<T = Record<string, unknown>> {
  markdown: string;
  data: T;
}

function buildNodeTags(treeId: string, displayCode: string, extra: string[] = []): string[] {
  return Array.from(
    new Set(['session-tree', `st-tree:${treeId}`, `st-node:${displayCode}`, ...extra]),
  );
}

function navigationLines(nav: NavigationGuide): string[] {
  const lines = [nav.markdownLink ?? nav.fallbackHint];
  if (nav.startPrompt) lines.push(`打开后发送预填的 \`${nav.startPrompt}\`，即可绑定新对话并载入背景。`);
  if (nav.cliCommand) lines.push(`也可以在项目目录的终端运行 \`${nav.cliCommand}\`。`);
  return lines;
}

function selectedSource(node: QuestionNode, params: ConversationSource) {
  const source = getCurrentSession(node);
  if (params.expectedSource !== undefined && params.expectedSource !== (source ? sessionKey(source) : '')) {
    throw new Error('当前对话已变更，请刷新后确认来源和目标 Agent。');
  }
  return source;
}

function assertSameCurrent(node: QuestionNode | undefined, expected?: SessionBinding, created?: SessionBinding) {
  const current = node && getCurrentSession(node);
  if (!node || (current && sessionKey(current)) !== (expected && sessionKey(expected))) {
    const recovery = created ? ' 已创建的对话 ' + created.sessionId + ' 可手动挂载。' : '';
    throw new Error('操作期间节点或当前对话已变更，请刷新。' + recovery);
  }
}

export class SessionTreeService {
  private readonly adapter: AgentAdapter;
  private readonly opts: SessionTreeServiceOptions;

  constructor(adapter: AgentAdapter, opts: SessionTreeServiceOptions = {}) {
    this.adapter = adapter;
    this.opts = opts;
  }

  get agentType(): AgentType {
    return this.adapter.agentType === 'manual' ? 'antigravity' : this.adapter.agentType;
  }

  private navigation(node: QuestionNode, workspace: string, label?: string): NavigationGuide {
    const current = getCurrentSession(node);
    if (!current || current.agentType === this.agentType) {
      return this.adapter.buildNavigationGuide(node, label, workspace);
    }
    const uri = sessionOpenUri(current.agentType, current.sessionId);
    const host = current.agentType === 'codex' ? 'Codex' : current.agentType === 'antigravity' ? 'Antigravity' : current.agentType;
    return {
      canDirectJump: Boolean(uri), openUri: uri,
      markdownLink: uri && '[' + (label ?? '打开') + ' · ' + host + ' (' + node.displayCode + ')](' + uri + ')',
      cliCommand: uri && current.agentType === 'codex' ? 'codex resume ' + current.sessionId : undefined,
      fallbackHint: '请在 ' + host + ' 中打开当前对话。',
    };
  }

  private async handoff(node: QuestionNode, params: ConversationSource) {
    const source = getCurrentSession(node);
    const fromCurrent = source && params.currentSessionId?.trim() === source.sessionId &&
      (params.callerAgent ?? this.agentType) === source.agentType;
    let summary = !params.nodeOnly && (fromCurrent || !source || this.adapter.agentType === 'manual')
      ? params.contextSummary?.trim() || '' : '';
    if (source && source.agentType !== this.agentType && !summary && !params.nodeOnly) {
      const adapter = this.opts.sourceAdapter?.(source.agentType, params.workspacePath);
      if (adapter?.agentType === source.agentType && adapter.summarizeSession) {
        summary = await adapter.summarizeSession(source.sessionId).catch(() => '');
      }
      if (!summary) throw new Error('无法读取当前对话摘要。请检查来源客户端，或选择“仅用节点资料”后重试。');
    }
    return buildHandoffSummary(node, summary);
  }

  private async notifyWorkspace(
    workspacePath: string,
    conversationId?: string,
    projectId?: string,
  ): Promise<void> {
    if (!this.opts.onWorkspaceActivity) return;
    try {
      await this.opts.onWorkspaceActivity({ workspacePath, conversationId, projectId });
    } catch {
      // ignore registry notification failures
    }
  }

  private adapterForSession(agent: AgentType, workspacePath: string): AgentAdapter | undefined {
    if (this.adapter.agentType === agent) return this.adapter;
    return this.opts.sourceAdapter?.(agent, workspacePath);
  }

  private async syncRenumberedSessionTitles(
    doc: SessionTreeDocument,
    renumbered: RenumberedNodeInfo[],
    workspacePath: string,
  ): Promise<void> {
    if (renumbered.length === 0) return;
    await Promise.all(
      renumbered.map(async ({ nodeId }) => {
        const n = doc.nodes[nodeId];
        if (!n) return;
        const session = getCurrentSession(n);
        const targetAdapter = session ? this.adapterForSession(session.agentType, workspacePath) : undefined;
        if (!session || !targetAdapter) return;
        await targetAdapter.updateSessionMeta(session.sessionId, {
          title: formatNodeSessionTitle(n),
          tags: buildNodeTags(doc.treeId, n.displayCode, n.tags),
          groupId: doc.treeId,
        });
      }),
    );
  }

  /**
   * Checks liveness of all active sessions bound in `.session-tree/tree.json` against the host
   * and marks any deleted sessions as `status: 'deleted'` (updating tree.json & TREE.md atomically),
   * while preserving all question nodes, backgrounds, and conclusions.
   */
  async reconcileSessions(workspacePath: string): Promise<ReconcileSessionsResult> {
    const store = new SessionTreeStore(workspacePath);
    if (!store.exists()) {
      return { changed: false, detachedSessionIds: [], affectedNodeIds: [], doc: null };
    }
    const doc = await store.load();
    if (!doc) {
      return { changed: false, detachedSessionIds: [], affectedNodeIds: [], doc: null };
    }

    if (!this.adapter.getCapabilities().canListSessions) {
      return { changed: false, detachedSessionIds: [], affectedNodeIds: [], doc };
    }
    const activeIds = new Set<string>();
    for (const node of Object.values(doc.nodes)) {
      for (const s of node.sessions) {
        if (isSessionActive(s) && s.agentType === this.adapter.agentType) {
          activeIds.add(s.sessionId);
        }
      }
    }

    if (activeIds.size === 0) {
      return { changed: false, detachedSessionIds: [], affectedNodeIds: [], doc };
    }

    const checks = await Promise.all(
      Array.from(activeIds).map(async (sid) => ({
        sid,
        liveness: await this.adapter.checkSessionLiveness(sid),
      })),
    );

    const deletedIds = checks.filter((c) => c.liveness === 'deleted').map((c) => c.sid);
    if (deletedIds.length === 0) {
      return { changed: false, detachedSessionIds: [], affectedNodeIds: [], doc };
    }

    const outcome = await store.transact((latest) => {
      if (!latest) {
        throw new Error('Tree disappeared during session reconciliation.');
      }
      const marked = markSessionsDeleted(latest, deletedIds, undefined, this.agentType);
      return {
        doc: marked.doc,
        result: marked,
      };
    });

    return {
      changed: outcome.detachedCount > 0,
      detachedSessionIds: deletedIds,
      affectedNodeIds: outcome.affectedNodeIds,
      doc: outcome.doc,
    };
  }

  async createRoot(params: CreateRootParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    const sessionId = params.currentSessionId?.trim();

    let projectId: string | undefined;
    let environmentId: string | undefined;
    if (sessionId) {
      const info = await this.adapter.getSessionInfo(sessionId);
      projectId = info?.projectId;
      environmentId = info?.environmentId;
    }

    const { doc, node, renumberedNodes, paths } = await store.transact(async (existing) => {
      const base = existing ?? createEmptyTree(params.treeTitle?.trim() || params.title.trim());

      const initialBinding: SessionBinding | undefined = sessionId
        ? {
            agentType: this.agentType,
            sessionId,
            projectId,
            environmentId,
            openUri: sessionOpenUri(this.agentType, sessionId),
            role: 'primary',
            status: 'active',
            titleSnapshot: `[${base.rootIds.length + 1}] ${params.title.trim()}`,
            boundAt: new Date().toISOString(),
          }
        : undefined;

      const added = addRootNode(base, {
        title: params.title,
        question: params.question,
        contextSummary: params.contextSummary,
        tags: params.tags,
        session: initialBinding,
      });

      return {
        doc: added.doc,
        result: {
          doc: added.doc,
          node: added.node,
          renumberedNodes: added.renumberedNodes,
        },
      };
    }).then((res) => ({
      ...res,
      paths: { jsonPath: store.jsonPath, markdownPath: store.markdownPath },
    }));

    await this.syncRenumberedSessionTitles(doc, renumberedNodes, params.workspacePath);

    let metaSynced = false;
    if (sessionId) {
      metaSynced = await this.adapter.updateSessionMeta(sessionId, {
        title: formatNodeSessionTitle(node),
        tags: buildNodeTags(doc.treeId, node.displayCode, node.tags),
        groupId: doc.treeId,
      });
    }
    await this.notifyWorkspace(params.workspacePath, sessionId, projectId);

    const lines: string[] = [
      `✅ **已创建根问题节点 \`[${node.displayCode}]\` ${node.title}**`,
      `- **所属问题树**：${doc.title} (\`${doc.treeId}\`, \`rev ${doc.revision}\`)`,
      `- **数据文件**：\`${paths.jsonPath}\` & \`${paths.markdownPath}\``,
    ];
    if (sessionId) {
      lines.push(
        `- **当前会话绑定**：已绑定 \`${sessionId}\`${metaSynced ? '（已同步对话标题与分组）' : ''}`,
      );
    }

    return {
      markdown: lines.join('\n'),
      data: {
        treeId: doc.treeId,
        revision: doc.revision,
        node,
        jsonPath: paths.jsonPath,
        markdownPath: paths.markdownPath,
        metaSynced,
      },
    };
  }

  async branchSubquestion(params: BranchSubquestionParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    const existing = await store.load();
    if (!existing) {
      throw new Error(
        '当前工作区尚未初始化问题树（未找到 .session-tree/tree.json）。请先调用 st_create_root 将当前主线问题登记为根节点 [1]，再分叉子问题。',
      );
    }

    const parent = resolveNodeRef(
      existing,
      params.parentNodeRef,
      params.currentSessionId,
      params.callerAgent ?? this.agentType,
    );
    if (params.expectedTreeId && existing.treeId !== params.expectedTreeId) {
      throw new Error('问题树已更换，请刷新并重新选择父节点。');
    }
    if (!parent) {
      throw new Error(
        `无法定位父问题节点（parentNodeRef=${params.parentNodeRef ?? '未传'}, currentSessionId=${params.currentSessionId ?? '未传'}）。请显式传入 parentNodeRef（例如 "1"）或先调用 st_bind_session 将当前对话绑定到树上某个节点。`,
      );
    }

    const agent = this.agentType;
    const source = selectedSource(parent, params);
    const parentSession = source?.agentType === agent ? source : undefined;
    const existingChildId = params.existingChildSessionId?.trim();
    if (existingChildId && params.currentSessionId &&
        (!parentSession || parentSession.sessionId !== params.currentSessionId.trim())) {
      throw new Error('原生分支的来源已不是父节点当前对话，未自动登记。请手动挂载。');
    }
    const caps = this.adapter.getCapabilities();
    const shouldSpawn = !existingChildId && params.spawnSession !== false &&
      (this.adapter.agentType !== 'manual' || params.requireSession === true);
    const nativeFork = shouldSpawn && parentSession !== undefined;
    if (nativeFork && !caps.canForkSession) {
      throw new Error(`${agent} 暂不支持原生 Fork，未创建子问题。请先在客户端分叉，再挂载子对话。`);
    }
    if (shouldSpawn && !parentSession && !caps.canCreateSession) {
      throw new Error(`${agent} 暂不支持自动新建对话，未创建子问题。`);
    }
    const shouldAutoPrompt = params.autoSendPrompt !== false;
    const needsReplay = !nativeFork && !existingChildId;
    const contextSummary = needsReplay ? await this.handoff(parent, params)
      : existingChildId ? params.contextSummary ?? '' : '';

    // Preview child node on current snapshot so we can generate exact displayCode and bootstrap prompt
    const preview = branchChildNode(existing, {
      parentId: parent.id,
      title: params.title,
      question: params.question,
      contextSummary,
      tags: params.tags,
    });

    const initialMessage = (doc: SessionTreeDocument, node: QuestionNode) =>
      needsReplay ? buildSubquestionBootstrapPrompt(doc, node) : node.question;

    let spawnedSession: SessionBinding | undefined;
    let spawnError: string | undefined;

    if (existingChildId) {
      // Native UI Fork / manually created conversation: bind existing conversation directly!
      const childInfo = await this.adapter.getSessionInfo(existingChildId);
      spawnedSession = {
        agentType: agent,
        sessionId: existingChildId,
        projectId: childInfo?.projectId ?? parentSession?.projectId,
        environmentId: childInfo?.environmentId ?? parentSession?.environmentId,
        openUri: sessionOpenUri(agent, existingChildId),
        role: 'primary',
        status: 'active',
        titleSnapshot: formatNodeSessionTitle(preview.node),
        boundAt: new Date().toISOString(),
      };
    } else if (shouldSpawn) {
      // Project hints never select a fork source or supply discussion text.
      const origin = parentSession ?? getLastKnownProjectContext(existing, parent, agent);
      const request = {
        projectId: origin?.projectId,
        environmentId: origin?.environmentId,
        title: formatNodeSessionTitle(preview.node),
        tags: buildNodeTags(existing.treeId, preview.node.displayCode, preview.node.tags),
        groupId: existing.treeId,
        initialPrompt: shouldAutoPrompt ? initialMessage(preview.doc, preview.node) : undefined,
        model: params.model,
      };
      const createRes = parentSession
        ? await this.adapter.forkSession({ ...request, parentSessionId: parentSession.sessionId })
        : await this.adapter.createChildSession(request);

      if (createRes.created && createRes.session?.sessionId && createRes.session.agentType === agent &&
          createRes.session.sessionId !== parentSession?.sessionId) {
        spawnedSession = createRes.session;
      } else if (nativeFork) {
        throw new Error(`原生 Fork 失败：${createRes.error || '未返回独立的子对话 ID。'}`);
      } else {
        spawnError = createRes.error;
      }
    }

    if ((shouldSpawn || params.requireSession) && !spawnedSession?.sessionId) {
      throw new Error(spawnError || '未能创建独立对话，请检查所选客户端连接后重试。');
    }

    // Do not restore an old snapshot if the tree disappeared while waiting for the host.
    const committed = await store.transact((latest) => {
      if (!latest || latest.treeId !== existing.treeId) {
        throw new Error('分叉期间问题树已被删除或替换，请刷新后重试。');
      }
      // A native fork notice may race this request. Deduplicate under the tree
      // lock, before any attachment can rename an already-bound conversation.
      if (spawnedSession) {
        const bound = findNodeBySessionId(latest, spawnedSession.sessionId, true, agent);
        if (bound) {
          const latestParent = latest.nodes[parent.id];
          if (!latestParent || bound.parentId !== parent.id || getCurrentSession(bound, agent)?.sessionId !== spawnedSession.sessionId) {
            throw new Error('该对话已绑定其他节点，请选择独立的子对话。');
          }
          return { doc: null, result: {
            doc: latest, node: bound, parent: latestParent, renumberedNodes: [], reused: true,
          } };
        }
      }
      assertSameCurrent(latest.nodes[parent.id], source, spawnedSession);
      const branched = branchChildNode(latest, {
        parentId: parent.id,
        title: params.title,
        question: params.question,
        contextSummary,
        tags: params.tags,
        session: spawnedSession,
      });
      return {
        doc: branched.doc,
        result: { ...branched, reused: false },
      };
    });

    await this.syncRenumberedSessionTitles(committed.doc, committed.renumberedNodes, params.workspacePath);
    if (spawnedSession && !committed.reused) {
      if (existingChildId || preview.node.displayCode !== committed.node.displayCode) {
        await this.adapter.updateSessionMeta(spawnedSession.sessionId, {
          title: formatNodeSessionTitle(committed.node),
          tags: buildNodeTags(existing.treeId, committed.node.displayCode, committed.node.tags),
          groupId: existing.treeId,
        });
      }
      if (parentSession) {
        await this.adapter.updateSessionMeta(parentSession.sessionId, { groupId: existing.treeId });
      }
    }

    await this.notifyWorkspace(
      params.workspacePath,
      spawnedSession?.sessionId ?? parentSession?.sessionId,
      spawnedSession?.projectId ?? parentSession?.projectId,
    );

    const bootstrapPrompt = initialMessage(committed.doc, committed.node);
    const nav = this.adapter.buildNavigationGuide(committed.node, '进入子问题对话', store.workspacePath);
    const lines: string[] = [
      `🌿 **已从 \`[${committed.parent.displayCode}] ${committed.parent.title}\` 分叉出子问题 \`[${committed.node.displayCode}] ${committed.node.title}\`**`,
      '',
    ];

    if (agent === 'codex') {
      lines.push(...navigationLines(nav));
      if (spawnedSession) {
        lines.push(`已绑定 Codex 对话 \`${spawnedSession.sessionId}\`。讨论完成后用 \`$session-tree:back\` 写回结论。`);
      }
    } else if (existingChildId && spawnedSession) {
      lines.push(
        `- 已将当前分叉对话 \`${existingChildId}\` 直接挂载为子节点 \`[${committed.node.displayCode}]\`（无需另开新窗口），可在右侧 **SessionTree** 面板实时查看或随时使用 \`/back\` 返回父对话。`,
      );
    } else if (spawnedSession && nav.markdownLink) {
      lines.push(`### ${nav.markdownLink}`);
      if (nativeFork) {
        lines.push(`- 已通过原生 Fork 继承父对话历史${shouldAutoPrompt ? '，并发送子问题' : ''}。`);
      } else {
        lines.push(shouldAutoPrompt ? '- 已向新对话发送背景摘要和子问题。' : '- 已创建独立空白子对话。');
      }
    } else {
      lines.push(
        `> ⚠️ 未能自动创建独立会话${spawnError ? `（原因：${spawnError}）` : ''}，子问题节点已安全写入 \`.session-tree/tree.json\`。`,
      );
      lines.push(
        `> 请手动新建一个对话，运行 \`/tree attach ${committed.node.displayCode}\` 或粘贴以下启动上下文：`,
      );
      lines.push('');
      lines.push('```markdown');
      lines.push(bootstrapPrompt);
      lines.push('```');
    }

    lines.push('');
    lines.push(`- **问题**：${committed.node.question}`);
    if (committed.node.contextSummary) lines.push(`- **节点背景摘要**：${committed.node.contextSummary}`);

    return {
      markdown: lines.join('\n'),
      data: {
        treeId: committed.doc.treeId,
        revision: committed.doc.revision,
        node: committed.node,
        parent: committed.parent,
        spawnedSession: spawnedSession ?? null,
        spawnError: spawnError ?? null,
        navigation: nav,
        bootstrapPrompt,
      },
    };
  }

  async resolveNode(params: ResolveNodeParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);

    const { doc, node, parent } = await store.transact((existing) => {
      if (!existing) {
        throw new Error('当前工作区尚未初始化问题树（未找到 .session-tree/tree.json）。');
      }
      const target = resolveNodeRef(existing, params.nodeRef, params.currentSessionId, this.agentType);
      if (!target) {
        throw new Error(
          `无法定位要沉淀结论的节点（nodeRef=${params.nodeRef ?? '未传'}, currentSessionId=${params.currentSessionId ?? '未传'}）。请传入 nodeRef（如 "1.1"）。`,
        );
      }

      const resolved = resolveOrParkNode(existing, {
        nodeId: target.id,
        status: params.status,
        conclusionSummary: params.conclusionSummary,
        references: params.references,
        appendNotes: params.appendNotes,
      });

      return {
        doc: resolved.doc,
        result: resolved,
      };
    });

    // Update current session title to reflect ✅ or ⏸️ status
    const activeSession = getCurrentSession(node);
    const targetAdapter = activeSession
      ? this.adapterForSession(activeSession.agentType, params.workspacePath)
      : undefined;
    if (activeSession && targetAdapter) {
      await targetAdapter.updateSessionMeta(activeSession.sessionId, {
        title: formatNodeSessionTitle(node),
        ...(params.archiveSession ? { archived: true } : {}),
      });
    }

    const stats = computeTreeStats(doc);
    const lines: string[] = [
      `${statusIcon(node.status)} **节点 \`[${node.displayCode}] ${node.title}\` 已标记为「${statusLabel(node.status)}」并写回问题树**`,
      '',
      `**沉淀结论摘要**：`,
      `> ${node.conclusionSummary.replace(/\n/g, '\n> ')}`,
    ];

    if (node.references.length > 0) {
      lines.push(
        `- **关联产物**：${node.references.map((r) => `\`${r.path}\`${r.label ? ` (${r.label})` : ''}`).join(', ')}`,
      );
    }

    let parentNavigation = null;
    let parentReplayPrompt: string | null = null;

    lines.push('');
    if (parent) {
      parentNavigation = this.navigation(parent, store.workspacePath, '↩️ 点击回到父问题继续主线');
      if ((getCurrentSession(parent)?.agentType ?? this.agentType) === 'codex') {
        if (!parentNavigation.canDirectJump) parentReplayPrompt = buildNodeReplayPrompt(doc, parent);
        lines.push(...navigationLines(parentNavigation));
        lines.push('启用 Hook 后，回到父对话发言时会自动同步结论。也可以发送 `$session-tree:tree` 查看进展。');
      } else if (parentNavigation.canDirectJump && parentNavigation.markdownLink) {
        lines.push(`### ${parentNavigation.markdownLink}`);
        lines.push(
          `- 切回父问题对话后直接发言即可，SessionTree 会自动把本次 \`[${node.displayCode}]\` 的结论同步给父对话。`,
        );
      } else {
        parentReplayPrompt = buildNodeReplayPrompt(doc, parent);
        lines.push(
          `> 父问题 \`[${parent.displayCode}] ${parent.title}\` 暂无可直接跳转的会话，可在新会话执行 \`/tree resume ${parent.displayCode}\` 续接主线。`,
        );
      }
    } else {
      lines.push(
        `🎉 这是根问题节点！当前整棵问题树进度：🟢 已解决 ${stats.resolved} · 🔵 进行中 ${stats.active} · 🟡 已搁置 ${stats.parked}。`,
      );
    }

    return {
      markdown: lines.join('\n'),
      data: {
        treeId: doc.treeId,
        revision: doc.revision,
        node,
        parent,
        parentNavigation,
        parentReplayPrompt,
        stats,
      },
    };
  }

  async getTree(params: GetTreeParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    const reconciled = await this.reconcileSessions(params.workspacePath);
    let doc = reconciled.doc ?? (await store.load());
    if (!doc) {
      await this.notifyWorkspace(params.workspacePath);
      return {
        markdown:
          `当前工作区尚未创建科研问题树。可使用 \`${this.agentType === 'codex' ? '$session-tree:tree' : '/tree'} init <核心科研问题>\` 创建根节点 \`[1]\`。`,
        data: {
          exists: false,
          tree: null,
        },
      };
    }

    const sessionId = params.currentSessionId?.trim();
    const activeNode = sessionId ? findNodeBySessionId(doc, sessionId, false, this.agentType) : null;
    await this.notifyWorkspace(params.workspacePath, activeNode ? sessionId : undefined);
    let newlySyncedChildren: QuestionNode[] = [];

    if (activeNode) {
      const synced = await store.consumeChildConclusions(doc, activeNode.id, sessionId, this.agentType);
      doc = synced.doc;
      newlySyncedChildren = synced.children;
    }

    let rootNodeId: string | undefined;
    if (params.rootNodeRef) {
      const subRoot = resolveNodeRef(doc, params.rootNodeRef);
      if (!subRoot) {
        throw new Error(`未找到指定的子树根节点 "${params.rootNodeRef}"。`);
      }
      rootNodeId = subRoot.id;
    }

    const render = params.detailed ? renderTreeMarkdown : renderChatTreeSummary;
    const treeMd = render(doc, {
      agentType: this.agentType,
      highlightNodeId: activeNode?.id,
      rootNodeId,
      navigationFor: (node) => this.navigation(node, store.workspacePath),
    });

    const headerNotice: string[] = [];
    if (reconciled.changed) {
      headerNotice.push(
        `🔄 **已自动同步会话存活状态**：检测到 ${reconciled.detachedSessionIds.length} 个关联对话已被删除，已自动解绑失效链接并完整保留对应问题节点与结论。`,
      );
      headerNotice.push('');
    }
    if (newlySyncedChildren.length > 0) {
      headerNotice.push('🔔 **下属子问题最新沉淀结论（已同步至当前节点）**：');
      for (const child of newlySyncedChildren) {
        headerNotice.push(
          `- ${statusIcon(child.status)} **[${child.displayCode}] ${child.title}**：${child.conclusionSummary}`,
        );
      }
      headerNotice.push('');
    }

    return {
      markdown: [...headerNotice, treeMd, `> 完整笔记已同步至 \`${store.markdownPath}\``].join('\n'),
      data: {
        exists: true,
        tree: doc,
        activeNodeId: activeNode?.id ?? null,
        historicalNodeId: !activeNode && sessionId
          ? findNodeBySessionId(doc, sessionId, true, this.agentType)?.id ?? null : null,
        newlySyncedChildren,
        jsonPath: store.jsonPath,
        markdownPath: store.markdownPath,
      },
    };
  }

  async getNodeContext(params: GetNodeContextParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    const snapshot = await store.load();
    if (!snapshot) {
      throw new Error('当前工作区尚未创建科研问题树（未找到 .session-tree/tree.json）。');
    }

    const target = resolveNodeRef(snapshot, params.nodeRef, params.currentSessionId, this.agentType);
    if (!target) {
      throw new Error(
        `未找到目标节点（nodeRef=${params.nodeRef ?? '未传'}, currentSessionId=${params.currentSessionId ?? '未传'}）。`,
      );
    }

    const { doc, children: unsynced } =
      params.markChildrenSynced === false || !params.currentSessionId ||
      getCurrentSession(target, this.agentType)?.sessionId !== params.currentSessionId.trim()
        ? { doc: snapshot, children: collectUnsyncedChildConclusions(snapshot, target.id) }
        : await store.consumeChildConclusions(
            snapshot,
            target.id,
            params.currentSessionId.trim(),
            this.agentType,
          );

    const freshNode = doc.nodes[target.id]!;
    const ancestors = getAncestorChain(doc, freshNode.id);
    const children = freshNode.childIds
      .map((id) => doc!.nodes[id])
      .filter((n): n is QuestionNode => Boolean(n));
    const replayPrompt = buildNodeReplayPrompt(doc, freshNode);
    const navigation = this.navigation(freshNode, store.workspacePath);

    return {
      markdown: replayPrompt,
      data: {
        treeId: doc.treeId,
        revision: doc.revision,
        node: freshNode,
        ancestors,
        children,
        unsyncedChildrenJustSynced: unsynced,
        navigation,
        replayPrompt,
      },
    };
  }

  async bindSession(params: BindSessionParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    const agentType = params.agentType ?? this.agentType;

    let projectId: string | undefined;
    let environmentId: string | undefined;
    if (agentType === this.agentType && agentType === 'antigravity') {
      const info = await this.adapter.getSessionInfo(params.sessionId);
      projectId = info?.projectId;
      environmentId = info?.environmentId;
    }

    const { doc, node } = await store.transact((existing) => {
      if (!existing) {
        throw new Error('当前工作区尚未初始化问题树（未找到 .session-tree/tree.json）。');
      }
      const target = resolveNodeRef(existing, params.nodeRef);
      if (!target) {
        throw new Error(`未找到编号或 ID 为 "${params.nodeRef}" 的节点。`);
      }

      // An approved hook may have just attached this thread before the skill ran.
      if (!params.role &&
          findNodeBySessionId(existing, params.sessionId, false, agentType)?.id === target.id) {
        return { doc: null, result: { doc: existing, node: target } };
      }
      if (target.sessions.some(s => s.agentType === agentType && s.sessionId === params.sessionId.trim() &&
          s.status === 'historical')) throw new Error('该对话属于历史记录，请在历史对话中选择“设为当前对话”。');
      const bound = bindSessionToNode(existing, {
        nodeId: target.id,
        binding: {
          agentType,
          sessionId: params.sessionId.trim(),
          projectId,
          environmentId,
          openUri: sessionOpenUri(agentType, params.sessionId.trim()),
          role: params.role,
          titleSnapshot: formatNodeSessionTitle(target),
        },
      });
      return { doc: bound.doc, result: bound };
    });

    let metaSynced = false;
    if (agentType === this.agentType && agentType === 'antigravity') {
      await this.notifyWorkspace(params.workspacePath, params.sessionId.trim(), projectId);
      metaSynced = await this.adapter.updateSessionMeta(params.sessionId.trim(), {
        title: formatNodeSessionTitle(node),
        tags: buildNodeTags(doc.treeId, node.displayCode, node.tags),
        groupId: doc.treeId,
      });
    }

    const replayPrompt = agentType === 'codex'
      ? buildBoundNodePrompt(doc, node)
      : buildNodeReplayPrompt(doc, node);
    return {
      markdown: [
        `🔗 **已将当前会话 \`${params.sessionId}\` 绑定至节点 \`[${node.displayCode}] ${node.title}\`**${metaSynced ? '（已同步对话标题与分组）' : ''}`,
        '',
        replayPrompt,
      ].join('\n'),
      data: {
        treeId: doc.treeId,
        revision: doc.revision,
        node,
        metaSynced,
        replayPrompt,
      },
    };
  }

  async updateNodeDetails(params: UpdateNodeParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);

    const { doc, node } = await store.transact((existing) => {
      if (!existing) {
        throw new Error('当前工作区尚未初始化问题树（未找到 .session-tree/tree.json）。');
      }
      const target = resolveNodeRef(existing, params.nodeRef, params.currentSessionId, this.agentType);
      if (!target) {
        throw new Error(
          `无法定位要更新的节点（nodeRef=${params.nodeRef ?? '未传'}, currentSessionId=${params.currentSessionId ?? '未传'}）。`,
        );
      }

      if ((params.expectedTreeId && params.expectedTreeId !== existing.treeId) ||
        (params.expectedUpdatedAt !== undefined && params.expectedUpdatedAt !== target.updatedAt)) {
        throw new Error('其他客户端刚更新了此节点，请复制草稿并重新打开编辑器。');
      }
      const updated = updateNode(existing, {
        nodeId: target.id,
        title: params.title,
        question: params.question,
        status: params.status,
        contextSummary: params.contextSummary,
        conclusionSummary: params.conclusionSummary,
        appendNotes: params.appendNotes,
        references: params.references,
        tags: params.tags,
      });
      return { doc: updated.doc, result: updated };
    });

    // Update the node's active session title (✅ / ⏸️ prefix) via its owning agent adapter.
    if (params.title !== undefined || params.status !== undefined) {
      const session = getCurrentSession(node);
      const targetAdapter = session
        ? this.adapterForSession(session.agentType, params.workspacePath)
        : undefined;
      if (session && targetAdapter) {
        await targetAdapter.updateSessionMeta(session.sessionId, {
          title: formatNodeSessionTitle(node),
        });
      }
    }

    return {
      markdown: `✏️ **已更新节点 \`[${node.displayCode}] ${node.title}\`**（当前状态：${statusIcon(node.status)} ${statusLabel(node.status)}，版本：\`rev ${doc.revision}\`）`,
      data: {
        treeId: doc.treeId,
        revision: doc.revision,
        node,
      },
    };
  }

  /** Explicit promotion leaves the session's original metadata and binding time intact. */
  async restoreSession(params: {
    workspacePath: string; nodeRef: string; sessionId: string; expectedTreeId?: string;
  }): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    const { doc, node, session } = await store.transact((existing) => {
      if (!existing || (params.expectedTreeId && params.expectedTreeId !== existing.treeId)) {
        throw new Error('问题树已更换，请刷新。');
      }
      const target = resolveNodeRef(existing, params.nodeRef);
      const history = target?.sessions.find(s => s.agentType === this.agentType &&
        s.sessionId === params.sessionId && s.status === 'historical');
      if (!target || !history) throw new Error('未找到所选的历史对话。');
      const bound = bindSessionToNode(existing, { nodeId: target.id, binding: { ...history, status: 'active' } });
      return { doc: bound.doc, result: { ...bound, session: getCurrentSession(bound.node)! } };
    });
    await this.notifyWorkspace(params.workspacePath, session.sessionId, session.projectId);
    const navigation = this.navigation(node, store.workspacePath);
    return {
      markdown: ['已将所选对话设为当前对话，节点与历史记录已保留。', ...navigationLines(navigation)].join('\n'),
      data: { treeId: doc.treeId, revision: doc.revision, node, session, navigation },
    };
  }

  async resumeNodeInNewSession(params: ResumeNodeSessionParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    const existing = await store.load();
    if (!existing) {
      throw new Error('当前工作区尚未初始化问题树（未找到 .session-tree/tree.json）。');
    }

    const target = resolveNodeRef(existing, params.nodeRef);
    if (!target) {
      throw new Error(`未找到编号或 ID 为 "${params.nodeRef}" 的节点。`);
    }

    if (params.expectedTreeId && params.expectedTreeId !== existing.treeId) throw new Error('问题树已更换，请刷新。');
    const source = selectedSource(target, params);
    if (params.switchAgent && source?.agentType === this.agentType) throw new Error('该节点已经在使用所选 Agent。');
    const replayPrompt = params.switchAgent || (source && source.agentType !== this.agentType)
      ? (await this.handoff(target, params)).replace(/^父问题：/, '当前问题：') + '\n\n请接着当前进展继续讨论这个问题。'
      : buildNodeReplayPrompt(existing, target);
    const knownProj = getLastKnownProjectContext(existing, target, this.agentType);
    const sessionTitle = formatNodeSessionTitle(target);
    const tags = buildNodeTags(existing.treeId, target.displayCode, target.tags);

    const createRes = await this.adapter.createChildSession({
      projectId: knownProj.projectId,
      environmentId: knownProj.environmentId,
      title: sessionTitle,
      tags,
      groupId: existing.treeId,
      initialPrompt: params.autoSendPrompt !== false ? replayPrompt : undefined,
      model: params.model,
    });

    if (!createRes.created || !createRes.session?.sessionId || createRes.session.agentType !== this.agentType) {
      throw new Error(
        createRes.error || '无法自动新建对话，请检查本地 ConversationService 连接状态。',
      );
    }

    const newSession = createRes.session;
    const { doc, node } = await store.transact((latest) => {
      if (!latest || latest.treeId !== existing.treeId) {
        throw new Error('新建对话时问题树已被删除或替换，请刷新后重试。');
      }
      assertSameCurrent(latest.nodes[target.id], source, newSession);
      if (findNodeBySessionId(latest, newSession.sessionId, true, this.agentType)) {
        throw new Error('客户端未返回独立的新对话，原对话保持不变。');
      }
      const bound = bindSessionToNode(latest, {
        nodeId: target.id,
        binding: {
          agentType: newSession.agentType,
          sessionId: newSession.sessionId,
          projectId: newSession.projectId,
          environmentId: newSession.environmentId,
          openUri: newSession.openUri,
          role: 'continuation',
          titleSnapshot: sessionTitle,
        },
      });
      return { doc: bound.doc, result: bound };
    });

    await this.notifyWorkspace(
      params.workspacePath,
      newSession.sessionId,
      newSession.projectId,
    );

    const nav = this.navigation(node, store.workspacePath, '打开当前对话');
    return {
      markdown: [
        `🔄 **已为节点 \`[${node.displayCode}] ${node.title}\` 创建续接对话**`,
        ...navigationLines(nav),
      ].join('\n'),
      data: {
        treeId: doc.treeId,
        revision: doc.revision,
        node,
        session: newSession,
        navigation: nav,
      },
    };
  }

  /**
   * Manually deletes a node (and its descendants, if any) from the tree.
   */
  async deleteTreeNode(params: DeleteNodeParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);

    const { doc, targetSnapshot, deletedNodeIds, renumberedNodes } = await store.transact(
      (existing) => {
        if (!existing) {
          throw new Error('当前工作区尚未初始化问题树（未找到 .session-tree/tree.json）。');
        }
        const target = resolveNodeRef(existing, params.nodeRef);
        if (!target) {
          throw new Error(`未找到编号或 ID 为 "${params.nodeRef}" 的节点。`);
        }

        if ((params.expectedTreeId && params.expectedTreeId !== existing.treeId) ||
          (params.expectedRevision !== undefined && params.expectedRevision !== existing.revision)) {
          throw new Error('问题树已有更新，请核对要删除的节点和子问题后再试。');
        }
        const del = deleteNode(existing, { nodeId: target.id });
        return {
          doc: del.doc,
          result: {
            doc: del.doc,
            targetSnapshot: target,
            deletedNodeIds: del.deletedNodeIds,
            renumberedNodes: del.renumberedNodes,
          },
        };
      },
    );

    await this.syncRenumberedSessionTitles(doc, renumberedNodes, params.workspacePath);

    return {
      markdown: `🗑️ **已从问题树中移除节点 \`[${targetSnapshot.displayCode}] ${targetSnapshot.title}\`**${deletedNodeIds.length > 1 ? `（含 ${deletedNodeIds.length - 1} 个子节点）` : ''}（版本：\`rev ${doc.revision}\`）`,
      data: {
        treeId: doc.treeId,
        revision: doc.revision,
        deletedNodeIds,
      },
    };
  }
}
