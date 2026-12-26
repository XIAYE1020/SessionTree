import {
  SessionTreeStore,
  addRootNode,
  bindSessionToNode,
  branchChildNode,
  buildNodeReplayPrompt,
  buildSubquestionBootstrapPrompt,
  collectUnsyncedChildConclusions,
  computeTreeStats,
  createEmptyTree,
  deleteNode,
  findNodeBySessionId,
  formatNodeSessionTitle,
  getAncestorChain,
  getLastKnownProjectContext,
  getLatestSession,
  isSessionActive,
  markChildrenSyncedToParent,
  markSessionsDeleted,
  renderChatTreeSummary,
  renderTreeMarkdown,
  resolveNodeRef,
  resolveOrParkNode,
  statusIcon,
  statusLabel,
  updateNode,
  type AgentAdapter,
  type AgentType,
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

export interface BranchSubquestionParams {
  workspacePath: string;
  parentNodeRef?: string;
  currentSessionId?: string;
  /**
   * When set (e.g. when a conversation was already created via Antigravity's native UI Fork button),
   * binds this existing conversation directly to the new child node instead of spawning a new session.
   */
  existingChildSessionId?: string;
  title: string;
  question: string;
  contextSummary: string;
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
  workspacePath: string;
  nodeRef: string;
}

export interface ResumeNodeSessionParams {
  workspacePath: string;
  nodeRef: string;
  contextSessionId?: string;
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

export class SessionTreeService {
  private readonly adapter: AgentAdapter;
  private readonly opts: SessionTreeServiceOptions;

  constructor(adapter: AgentAdapter, opts: SessionTreeServiceOptions = {}) {
    this.adapter = adapter;
    this.opts = opts;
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

  private async syncRenumberedSessionTitles(
    doc: SessionTreeDocument,
    renumbered: RenumberedNodeInfo[],
  ): Promise<void> {
    if (renumbered.length === 0) return;
    await Promise.all(
      renumbered.map(async ({ nodeId }) => {
        const n = doc.nodes[nodeId];
        if (!n) return;
        const agy = getLatestSession(n, 'antigravity');
        if (!agy) return;
        await this.adapter.updateSessionMeta(agy.sessionId, {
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
      const marked = markSessionsDeleted(latest, deletedIds);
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
            agentType: this.adapter.agentType === 'manual' ? 'antigravity' : this.adapter.agentType,
            sessionId,
            projectId,
            environmentId,
            openUri:
              this.adapter.agentType === 'antigravity'
                ? `conversation://${sessionId}`
                : undefined,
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

    await this.syncRenumberedSessionTitles(doc, renumberedNodes);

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
    );
    if (!parent) {
      throw new Error(
        `无法定位父问题节点（parentNodeRef=${params.parentNodeRef ?? '未传'}, currentSessionId=${params.currentSessionId ?? '未传'}）。请显式传入 parentNodeRef（例如 "1"）或先调用 st_bind_session 将当前对话绑定到树上某个节点。`,
      );
    }

    const latestParentSession = getLatestSession(parent, 'antigravity') ?? getLatestSession(parent);
    const parentSessionId = params.currentSessionId?.trim() || latestParentSession?.sessionId;

    // Preview child node on current snapshot so we can generate exact displayCode and bootstrap prompt
    const preview = branchChildNode(existing, {
      parentId: parent.id,
      title: params.title,
      question: params.question,
      contextSummary: params.contextSummary,
      tags: params.tags,
    });

    const bootstrapPrompt = buildSubquestionBootstrapPrompt(preview.doc, preview.node);
    const existingChildId = params.existingChildSessionId?.trim();
    const shouldSpawn = !existingChildId && params.spawnSession !== false;
    const shouldAutoPrompt = params.autoSendPrompt !== false;

    let spawnedSession: SessionBinding | undefined;
    let spawnError: string | undefined;

    if (existingChildId) {
      // Native UI Fork / manually created conversation: bind existing conversation directly!
      const childInfo = await this.adapter.getSessionInfo(existingChildId);
      const childProjectId = childInfo?.projectId ?? latestParentSession?.projectId;
      const childEnvId = childInfo?.environmentId ?? latestParentSession?.environmentId;
      const childTitle = formatNodeSessionTitle(preview.node);
      const childTags = buildNodeTags(
        existing.treeId,
        preview.node.displayCode,
        preview.node.tags,
      );

      spawnedSession = {
        agentType: this.adapter.agentType === 'manual' ? 'antigravity' : this.adapter.agentType,
        sessionId: existingChildId,
        projectId: childProjectId,
        environmentId: childEnvId,
        openUri:
          this.adapter.agentType === 'antigravity' || this.adapter.agentType === 'manual'
            ? `conversation://${existingChildId}`
            : undefined,
        role: 'primary',
        status: 'active',
        titleSnapshot: childTitle,
        boundAt: new Date().toISOString(),
      };

      await this.adapter.updateSessionMeta(existingChildId, {
        title: childTitle,
        tags: childTags,
        groupId: existing.treeId,
      });
      if (parentSessionId) {
        await this.adapter.updateSessionMeta(parentSessionId, {
          groupId: existing.treeId,
        });
      }
    } else if (shouldSpawn) {
      const childSessionTitle = formatNodeSessionTitle(preview.node);
      const childTags = buildNodeTags(
        existing.treeId,
        preview.node.displayCode,
        preview.node.tags,
      );

      const createRes = await this.adapter.createChildSession({
        parentSessionId,
        projectId: latestParentSession?.projectId,
        environmentId: latestParentSession?.environmentId,
        title: childSessionTitle,
        tags: childTags,
        groupId: existing.treeId,
        initialPrompt: shouldAutoPrompt ? bootstrapPrompt : undefined,
        model: params.model,
      });

      if (createRes.created && createRes.session) {
        spawnedSession = createRes.session;
        // Ensure parent session also shares the same conversationGroupId
        if (parentSessionId) {
          await this.adapter.updateSessionMeta(parentSessionId, {
            groupId: existing.treeId,
          });
        }
      } else {
        spawnError = createRes.error;
      }
    }

    // Commit atomically against latest disk state
    const committed = await store.transact((latest) => {
      const base = latest ?? existing;
      const branched = branchChildNode(base, {
        parentId: parent.id,
        title: params.title,
        question: params.question,
        contextSummary: params.contextSummary,
        tags: params.tags,
        session: spawnedSession,
      });
      return {
        doc: branched.doc,
        result: branched,
      };
    });

    await this.syncRenumberedSessionTitles(committed.doc, committed.renumberedNodes);

    await this.notifyWorkspace(
      params.workspacePath,
      spawnedSession?.sessionId ?? params.currentSessionId,
      spawnedSession?.projectId ?? latestParentSession?.projectId,
    );

    const nav = this.adapter.buildNavigationGuide(committed.node, '👉 点击进入子问题对话');
    const lines: string[] = [
      `🌿 **已从 \`[${committed.parent.displayCode}] ${committed.parent.title}\` 分叉出子问题 \`[${committed.node.displayCode}] ${committed.node.title}\`**`,
      '',
    ];

    if (existingChildId && spawnedSession) {
      lines.push(
        `- 已将当前分叉对话 \`${existingChildId}\` 直接挂载为子节点 \`[${committed.node.displayCode}]\`（无需另开新窗口），可在右侧 **SessionTree** 面板实时查看或随时使用 \`/back\` 返回父对话。`,
      );
    } else if (spawnedSession && nav.markdownLink) {
      lines.push(`### ${nav.markdownLink}`);
      lines.push(
        shouldAutoPrompt
          ? `- 已自动继承工程归属并向新对话投递结构化背景开场，点击上方链接即可直接展开讨论。`
          : `- 已创建独立空白子对话，点击上方链接即可进入讨论。`,
      );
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
    lines.push(`- **传入背景摘要**：${committed.node.contextSummary}`);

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
      const target = resolveNodeRef(existing, params.nodeRef, params.currentSessionId);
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
    const targetSessionId =
      params.currentSessionId?.trim() || getLatestSession(node, 'antigravity')?.sessionId;
    if (targetSessionId) {
      await this.adapter.updateSessionMeta(targetSessionId, {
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
      parentNavigation = this.adapter.buildNavigationGuide(parent, '↩️ 点击回到父问题继续主线');
      if (parentNavigation.canDirectJump && parentNavigation.markdownLink) {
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
    await this.notifyWorkspace(params.workspacePath, params.currentSessionId);
    const store = new SessionTreeStore(params.workspacePath);
    const reconciled = await this.reconcileSessions(params.workspacePath);
    let doc = reconciled.doc ?? (await store.load());
    if (!doc) {
      return {
        markdown:
          '当前工作区尚未创建科研问题树（未找到 `.session-tree/tree.json`）。可使用 `/tree init <核心科研问题>`（调用 `st_create_root`）创建根节点 `[1]`。',
        data: {
          exists: false,
          tree: null,
        },
      };
    }

    const sessionId = params.currentSessionId?.trim();
    const activeNode = sessionId ? findNodeBySessionId(doc, sessionId) : null;
    let newlySyncedChildren: QuestionNode[] = [];

    if (activeNode) {
      const unsynced = collectUnsyncedChildConclusions(doc, activeNode.id);
      if (unsynced.length > 0) {
        newlySyncedChildren = unsynced;
        doc = await store.transact((latest) => {
          const base = latest ?? doc!;
          const updated = markChildrenSyncedToParent(
            base,
            unsynced.map((c) => c.id),
          );
          return { doc: updated, result: updated };
        });
      }
    }

    let rootNodeId: string | undefined;
    if (params.rootNodeRef) {
      const subRoot = resolveNodeRef(doc, params.rootNodeRef);
      if (!subRoot) {
        throw new Error(`未找到指定的子树根节点 "${params.rootNodeRef}"。`);
      }
      rootNodeId = subRoot.id;
    }

    const treeMd = params.detailed
      ? renderTreeMarkdown(doc, {
          highlightSessionId: sessionId,
          highlightNodeId: activeNode?.id,
          rootNodeId,
          includeDetailedArchive: true,
        })
      : renderChatTreeSummary(doc, {
          highlightSessionId: sessionId,
          highlightNodeId: activeNode?.id,
          rootNodeId,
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
        newlySyncedChildren,
        jsonPath: store.jsonPath,
        markdownPath: store.markdownPath,
      },
    };
  }

  async getNodeContext(params: GetNodeContextParams): Promise<ServiceResult> {
    const store = new SessionTreeStore(params.workspacePath);
    let doc = await store.load();
    if (!doc) {
      throw new Error('当前工作区尚未创建科研问题树（未找到 .session-tree/tree.json）。');
    }

    const target = resolveNodeRef(doc, params.nodeRef, params.currentSessionId);
    if (!target) {
      throw new Error(
        `未找到目标节点（nodeRef=${params.nodeRef ?? '未传'}, currentSessionId=${params.currentSessionId ?? '未传'}）。`,
      );
    }

    const unsynced = collectUnsyncedChildConclusions(doc, target.id);
    if (params.markChildrenSynced !== false && unsynced.length > 0) {
      doc = await store.transact((latest) => {
        const base = latest ?? doc!;
        const updated = markChildrenSyncedToParent(
          base,
          unsynced.map((c) => c.id),
        );
        return { doc: updated, result: updated };
      });
    }

    const freshNode = doc.nodes[target.id]!;
    const ancestors = getAncestorChain(doc, freshNode.id);
    const children = freshNode.childIds
      .map((id) => doc!.nodes[id])
      .filter((n): n is QuestionNode => Boolean(n));
    const replayPrompt = buildNodeReplayPrompt(doc, freshNode);
    const navigation = this.adapter.buildNavigationGuide(freshNode);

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
    const agentType: AgentType =
      params.agentType ??
      (this.adapter.agentType === 'manual' ? 'antigravity' : this.adapter.agentType);

    let projectId: string | undefined;
    let environmentId: string | undefined;
    if (agentType === 'antigravity') {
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

      const bound = bindSessionToNode(existing, {
        nodeId: target.id,
        binding: {
          agentType,
          sessionId: params.sessionId.trim(),
          projectId,
          environmentId,
          openUri:
            agentType === 'antigravity'
              ? `conversation://${params.sessionId.trim()}`
              : undefined,
          role: params.role,
          titleSnapshot: formatNodeSessionTitle(target),
        },
      });
      return { doc: bound.doc, result: bound };
    });

    let metaSynced = false;
    if (agentType === 'antigravity') {
      metaSynced = await this.adapter.updateSessionMeta(params.sessionId.trim(), {
        title: formatNodeSessionTitle(node),
        tags: buildNodeTags(doc.treeId, node.displayCode, node.tags),
        groupId: doc.treeId,
      });
    }

    const replayPrompt = buildNodeReplayPrompt(doc, node);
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
      const target = resolveNodeRef(existing, params.nodeRef, params.currentSessionId);
      if (!target) {
        throw new Error(
          `无法定位要更新的节点（nodeRef=${params.nodeRef ?? '未传'}, currentSessionId=${params.currentSessionId ?? '未传'}）。`,
        );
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

    // If title or status changed, keep bound Antigravity session title in sync
    if (params.title !== undefined || params.status !== undefined) {
      const latestAgy = getLatestSession(node, 'antigravity');
      if (latestAgy) {
        await this.adapter.updateSessionMeta(latestAgy.sessionId, {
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

  /**
   * Creates a brand-new continuation conversation for an existing node (e.g., whose original
   * conversation was deleted by the user), seeding it with the full Context Replay prompt.
   */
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

    const replayPrompt = buildNodeReplayPrompt(existing, target);
    const knownProj = getLastKnownProjectContext(existing, target);
    const sessionTitle = formatNodeSessionTitle(target);
    const tags = buildNodeTags(existing.treeId, target.displayCode, target.tags);

    const createRes = await this.adapter.createChildSession({
      parentSessionId: params.contextSessionId,
      projectId: knownProj.projectId,
      environmentId: knownProj.environmentId,
      title: sessionTitle,
      tags,
      groupId: existing.treeId,
      initialPrompt: params.autoSendPrompt !== false ? replayPrompt : undefined,
      model: params.model,
    });

    if (!createRes.created || !createRes.session) {
      throw new Error(
        createRes.error || '无法自动创建续接对话，请检查本地 ConversationService 连接状态。',
      );
    }

    const newSession = createRes.session;
    const { doc, node } = await store.transact((latest) => {
      const base = latest ?? existing;
      const bound = bindSessionToNode(base, {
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

    const nav = this.adapter.buildNavigationGuide(node, '👉 点击进入新创建的续接对话');
    return {
      markdown: [
        `🔄 **已为节点 \`[${node.displayCode}] ${node.title}\` 创建续接对话并载入完整上下文**`,
        nav.markdownLink ? `\n### ${nav.markdownLink}` : '',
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

    await this.syncRenumberedSessionTitles(doc, renumberedNodes);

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
