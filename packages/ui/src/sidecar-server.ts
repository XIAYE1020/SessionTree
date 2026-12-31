import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import {
  SessionTreeStore,
  buildNodeReplayPrompt,
  computeTreeStats,
  findNodeBySessionId,
  getCurrentSession,
  hasDeletedSessionOnly,
  resolveNodeRef,
  type NodeStatus, type SessionBinding,
} from '@session-tree/core';
import {
  AntigravityAdapter,
  acknowledgePanelSwitch,
  loadWorkspaceRegistry,
  takePanelSwitch,
  persistRuntimeEndpointFromEnv,
  recordWorkspaceContext,
  resolveActiveWorkspace,
} from '@session-tree/adapter-antigravity';
import {
  desktopAdapter,
  desktopService,
  ensureAndOpenWebApp,
  SessionTreeService,
} from '@session-tree/mcp-server';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Record initial main.mjs bundle mtime so when `pnpm run install:agy` updates main.mjs on disk,
// this sidecar gracefully exits(0) and SidecarManager (restart_policy: "always") respawns the new bundle.
const INITIAL_BUNDLE_MTIME = (() => {
  try {
    return statSync(__filename).mtimeMs;
  } catch {
    return 0;
  }
})();

if (INITIAL_BUNDLE_MTIME > 0) {
  const timer = setInterval(() => {
    try {
      const curr = statSync(__filename).mtimeMs;
      if (curr !== INITIAL_BUNDLE_MTIME) {
        process.exit(0);
      }
    } catch {
      // ignore transient unlink/copy during upgrade
    }
  }, 2500);
  timer.unref();
}

/**
 * Resolves `<appData>/plugin_data/session-tree` inside a Sidecar runtime so the panel
 * shares the exact same endpoint & workspace caches written by MCP tools and Hooks.
 */
function resolveSidecarPluginDataDir(): string {
  if (process.env.PLUGIN_DATA?.trim()) {
    return process.env.PLUGIN_DATA.trim();
  }
  const sidecarAppData = process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR?.trim();
  if (sidecarAppData) {
    return join(resolvePath(sidecarAppData), 'plugin_data', 'session-tree');
  }
  const execDataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim();
  if (execDataDir) {
    for (let d = execDataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'sidecar_data') {
        return join(dirname(d), 'plugin_data', 'session-tree');
      }
    }
  }
  const appData =
    process.env.ANTIGRAVITY_APP_DATA_DIR?.trim() ||
    join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'session-tree');
}

const pluginDataDir = resolveSidecarPluginDataDir();
void persistRuntimeEndpointFromEnv(pluginDataDir);

function panelService(workspace: string, agent: unknown) {
  if (agent && agent !== 'antigravity' && agent !== 'codex') throw new Error('未知 Agent。');
  return desktopService(agent === 'codex' ? 'codex' : 'antigravity', workspace, {
    pluginDataDir,
    // The panel performs its own Antigravity switch via the SDK.
    navigate: agent === 'codex' ? undefined : async () => ({ status: 'accepted', message: '' }),
  });
}

function createService(): { adapter: AntigravityAdapter; service: SessionTreeService } {
  const adapter = new AntigravityAdapter({ pluginDataDir });
  const service = new SessionTreeService(adapter, {
    sourceAdapter: (host, path) =>
      host === 'codex' || host === 'antigravity'
        ? desktopAdapter(host, path, pluginDataDir)
        : undefined,
    onWorkspaceActivity: async ({ workspacePath, conversationId, projectId }) => {
      await recordWorkspaceContext({
        workspacePath,
        conversationId,
        projectId,
        pluginDataDir,
      });
    },
  });
  return { adapter, service };
}

// Throttle per-workspace session liveness sweeps to once every 4s on background polls
const RECONCILE_INTERVAL_MS = 4000;
const lastReconcileAt = new Map<string, number>();

async function reconcileIfDue(
  service: SessionTreeService,
  workspacePath: string,
  force = false,
) {
  const now = Date.now();
  const prev = lastReconcileAt.get(workspacePath) ?? 0;
  if (!force && now - prev < RECONCILE_INTERVAL_MS) {
    return;
  }
  lastReconcileAt.set(workspacePath, now);
  try {
    return await service.reconcileSessions(workspacePath);
  } catch {
    return;
  }
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function resolveConvId(data: Record<string, unknown>): string {
  return asString(data.conversationId) || asString(app.config?.conversationId);
}

function computeUiBuildHash(): string {
  const parts: string[] = [];
  for (const name of ['index.html', 'shared.css', 'styles.css', 'icons.svg', 'app.js', 'tree.html', 'tree.css', 'tree.js']) {
    try {
      const s = statSync(join(__dirname, name));
      parts.push(`${name}:${Math.floor(s.mtimeMs)}:${s.size}`);
    } catch {
      parts.push(`${name}:missing`);
    }
  }
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
}

const app = new SidecarApp();

app.api('/api/web-switch', async () => ({ request: await takePanelSwitch(pluginDataDir) }), 'GET');
app.api('/api/web-switch-result', async (data) => {
  await acknowledgePanelSwitch(asString(data.key), data.accepted === true, pluginDataDir);
  return { ok: true };
});

// Local fragment references work even in a sandboxed host iframe.
app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf8')
  .replace('<!-- tree-ui -->', () => readFileSync(join(__dirname, 'tree.html'), 'utf8'))
  .replace('<!-- tree-icons -->', () =>
    readFileSync(join(__dirname, 'icons.svg'), 'utf8').replaceAll('<symbol id="', '<symbol id="st-icon-')));

for (const name of ['shared.css', 'tree.css', 'styles.css']) {
  app.api('/' + name, () => new Response(readFileSync(join(__dirname, name), 'utf8'), { contentType: 'text/css' }), 'GET');
}

for (const name of ['app.js', 'tree.js']) {
  app.api('/' + name, () => new Response(readFileSync(join(__dirname, name), 'utf8'), {
    contentType: 'application/javascript',
  }), 'GET');
}

/**
 * Primary live snapshot endpoint polled by the sidebar UI.
 * Automatically reconciles deleted conversations every 4s (or immediately when forceReconcile=1).
 */
app.api(
  '/api/tree',
  async (data) => {
    const { adapter, service } = createService();
    const conversationId = resolveConvId(data);
    const explicitWorkspace = asString(data.workspace);
    const workspaceUriRaw = asString(data.workspaceUris);
    const workspaceUris = workspaceUriRaw
      ? workspaceUriRaw
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const forceReconcile = asString(data.forceReconcile) === '1';

    let projectId: string | undefined;
    if (conversationId && !explicitWorkspace && workspaceUris.length === 0) {
      const convInfo = await adapter.getSessionInfo(conversationId);
      projectId = convInfo?.projectId;
    }

    const { workspacePath, knownWorkspaces, binding } = await resolveActiveWorkspace({
      explicitWorkspacePath: explicitWorkspace || undefined,
      workspaceUris,
      conversationId: conversationId || undefined,
      projectId,
      pluginDataDir,
    });

    const workspaceItems = knownWorkspaces.map((ws) => ({
      path: ws,
      name: basename(ws) || ws,
      hasTree: new SessionTreeStore(ws).exists(),
    }));

    const uiBuildHash = computeUiBuildHash();

    if (!workspacePath) {
      const emptyEtag = createHash('sha256')
        .update(`no-ws|${conversationId}|${knownWorkspaces.join(',')}|${uiBuildHash}`)
        .digest('hex')
        .slice(0, 24);
      if (asString(data.etag) === emptyEtag && !forceReconcile) {
        return { unchanged: true, etag: emptyEtag, uiBuildHash, conversationId };
      }
      return {
        unchanged: false,
        etag: emptyEtag,
        uiBuildHash,
        conversationId,
        workspacePath: null,
        knownWorkspaces: workspaceItems,
        endpointAvailable: adapter.getEndpointDiagnostic().available,
        tree: null,
      };
    }

    const store = new SessionTreeStore(workspacePath);
    const rec = store.exists() ? await reconcileIfDue(service, workspacePath, forceReconcile) : undefined;
    const recentDetachedCount = rec?.detachedSessionIds.length ?? 0;
    const doc = rec ? rec.doc : binding?.doc ?? await store.load();
    const activeNode = doc && conversationId ? findNodeBySessionId(doc, conversationId, false, 'antigravity') : null;

    const historicalNodeId = doc && conversationId && !activeNode
      ? findNodeBySessionId(doc, conversationId, true, 'antigravity')?.id : undefined;
    // Enrich nodes with derived UI fields (activeSessionId, sessionDeleted)
    const derivedKeyParts: string[] = [];
    let deletedSessionsNodeCount = 0;
    const nodeUiMeta: Record<
      string,
      { activeSessionId: string | null; openUri: string | null; sessionDeleted: boolean }
    > = {};

    if (doc) {
      for (const node of Object.values(doc.nodes)) {
        const latest = getCurrentSession(node, 'antigravity');
        const sessionDeleted = hasDeletedSessionOnly(node);
        if (sessionDeleted) deletedSessionsNodeCount += 1;
        nodeUiMeta[node.id] = {
          activeSessionId: latest?.sessionId ?? null,
          openUri:
            latest?.openUri ??
            (latest?.agentType === 'antigravity' ? `conversation://${latest.sessionId}` : null),
          sessionDeleted,
        };
        derivedKeyParts.push(
          `${node.id}:${node.status}:${latest?.sessionId ?? 'none'}:${sessionDeleted ? 1 : 0}`,
        );
      }
    }

    const etag = createHash('sha256')
      .update(
        [
          uiBuildHash,
          workspacePath,
          conversationId,
          doc ? `${doc.treeId}@${doc.revision}` : 'no-tree',
          activeNode?.id ?? '',
          derivedKeyParts.join(';'),
          workspaceItems.map((w) => `${w.path}:${w.hasTree ? 1 : 0}`).join(','),
        ].join('|'),
      )
      .digest('hex')
      .slice(0, 24);

    if (asString(data.etag) === etag && !forceReconcile && recentDetachedCount === 0) {
      return {
        unchanged: true,
        etag,
        uiBuildHash,
        conversationId,
        workspacePath,
        activeNodeId: activeNode?.id ?? null, historicalNodeId,
      };
    }

    const baseStats = doc
      ? computeTreeStats(doc)
      : { total: 0, active: 0, resolved: 0, parked: 0 };

    return {
      unchanged: false,
      etag,
      uiBuildHash,
      conversationId,
      workspacePath,
      workspaceName: basename(workspacePath) || workspacePath,
      knownWorkspaces: workspaceItems,
      endpointAvailable: adapter.getEndpointDiagnostic().available,
      tree: doc,
      nodeUiMeta,
      activeNodeId: activeNode?.id ?? null, historicalNodeId,
      recentDetachedCount,
      stats: {
        ...baseStats,
        deletedSessionsNodeCount,
      },
      markdownFileUri: existsSync(store.markdownPath)
        ? pathToFileURL(store.markdownPath).href
        : null,
    };
  },
  'GET',
);

app.api('/api/create-root', async (data) => {
  try {
    const { service } = createService();
    const workspacePath = asString(data.workspacePath);
    const title = asString(data.title);
    const question = asString(data.question) || title;
    const contextSummary = asString(data.contextSummary);
    const bindCurrent = Boolean(data.bindCurrent);
    const conversationId = resolveConvId(data);

    if (!workspacePath || !title) {
      return { ok: false, error: '请填写工作区路径和根问题标题。' };
    }

    const res = await service.createRoot({
      workspacePath,
      title,
      question,
      contextSummary: contextSummary || undefined,
      currentSessionId: bindCurrent && conversationId ? conversationId : undefined,
    });
    return { ok: true, data: res.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/resume-node', async (data) => {
  try {
    const { service } = createService();
    const workspacePath = asString(data.workspacePath);
    const nodeRef = asString(data.nodeRef);
    const conversationId = resolveConvId(data);

    if (!workspacePath || !nodeRef) {
      return { ok: false, error: '缺少 workspacePath 或 nodeRef 参数。' };
    }

    const res = await service.resumeNodeInNewSession({
      workspacePath,
      nodeRef,
      contextSessionId: conversationId || undefined,
      autoSendPrompt: data.autoSendPrompt !== false,
    });

    const session = (res.data as { session?: { sessionId?: string } }).session;
    return {
      ok: true,
      newSessionId: session?.sessionId ?? null,
      data: res.data,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/update-node', async (data) => {
  try {
    const { service } = createService();
    const workspacePath = asString(data.workspacePath);
    const nodeRef = asString(data.nodeRef);
    if (!workspacePath || !nodeRef) {
      return { ok: false, error: '缺少 workspacePath 或 nodeRef 参数。' };
    }

    const statusRaw = asString(data.status);
    const validStatus: NodeStatus | undefined =
      statusRaw === 'active' || statusRaw === 'resolved' || statusRaw === 'parked'
        ? statusRaw
        : undefined;

    const res = await service.updateNodeDetails({
      workspacePath,
      nodeRef,
      expectedTreeId: asString(data.treeId) || undefined,
      expectedUpdatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
      ...(validStatus ? { status: validStatus } : {}),
      ...(typeof data.title === 'string' ? { title: data.title.trim() } : {}),
      ...(typeof data.question === 'string' ? { question: data.question.trim() } : {}),
      ...(typeof data.conclusionSummary === 'string'
        ? { conclusionSummary: data.conclusionSummary.trim() }
        : {}),
      ...(typeof data.appendNote === 'string' && data.appendNote.trim()
        ? { appendNotes: [data.appendNote.trim()] }
        : {}),
    });

    return { ok: true, data: res.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/delete-node', async (data) => {
  try {
    const { service } = createService();
    const workspacePath = asString(data.workspacePath);
    const nodeRef = asString(data.nodeRef);
    if (!workspacePath || !nodeRef) {
      return { ok: false, error: '缺少 workspacePath 或 nodeRef 参数。' };
    }

    const res = await service.deleteTreeNode({
      workspacePath, nodeRef, expectedTreeId: asString(data.treeId) || undefined,
      expectedRevision: typeof data.revision === 'number' ? data.revision : undefined,
    });
    return { ok: true, data: res.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/bind-session', async (data) => {
  try {
    const { service } = createService();
    const workspacePath = asString(data.workspacePath);
    const nodeRef = asString(data.nodeRef);
    const conversationId = resolveConvId(data);
    if (!workspacePath || !nodeRef || !conversationId) {
      return { ok: false, error: '未识别到当前对话 ID 或目标节点。' };
    }
    const res = await service.bindSession({
      workspacePath,
      nodeRef,
      sessionId: conversationId,
    });
    return { ok: true, data: res.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/branch-subquestion', async (data) => {
  const workspacePath = asString(data.workspacePath);
  const parentNodeRef = asString(data.parentNodeRef);
  const question = asString(data.question);
  if (!workspacePath || !parentNodeRef || !question) {
    return { ok: false, error: '请选择父节点并输入子问题。' };
  }

  try {
    const runtime = panelService(workspacePath, data.agent);
    const chars = Array.from(question.replace(/\s+/g, ' '));
    const title = chars.length > 36 ? chars.slice(0, 35).join('') + '…' : chars.join('');
    // The selected parent can belong to a different conversation than the host's active one.
    const result = await runtime.service.branchSubquestion({
      workspacePath, nodeOnly: data.nodeOnly === true,
      expectedSource: typeof data.expectedSource === 'string' ? data.expectedSource : undefined,
      expectedTreeId: asString(data.treeId),
      parentNodeRef,
      title,
      question,
      spawnSession: true,
      autoSendPrompt: true,
      requireSession: true,
    });
    const { node, spawnedSession } = result.data as {
      node: { id: string; displayCode: string };
      spawnedSession: { sessionId: string };
    };
    const navigation = await runtime.open(spawnedSession.sessionId);
    return { ok: true, agent: runtime.service.agentType, navigation,
      newSessionId: spawnedSession.sessionId, nodeId: node.id, displayCode: node.displayCode };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/session', async (data) => {
  try {
    const workspace = asString(data.workspacePath);
    const nodeRef = asString(data.nodeRef);
    const action = asString(data.action);
    const expectedTreeId = asString(data.treeId);
    if (!workspace || !nodeRef || !expectedTreeId ||
        (action !== 'open' && action !== 'restore' && action !== 'switch')) throw new Error('请选择有效节点和操作。');
    const runtime = panelService(workspace, data.agent);
    const result = await runtime.manage({
      action, nodeRef, expectedTreeId, sessionId: asString(data.sessionId), nodeOnly: data.nodeOnly === true,
      expectedSource: typeof data.expectedSource === 'string' ? data.expectedSource : undefined,
    });
    const session = result.data.session as SessionBinding;
    return { ok: true, agent: session.agentType, newSessionId: session.sessionId,
      navigation: await runtime.open(session.sessionId) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/branch-current', async (data) => {
  try {
    const { service } = createService();
    const workspacePath = asString(data.workspacePath);
    const parentNodeRef = asString(data.parentNodeRef);
    const title = asString(data.title);
    const question = asString(data.question) || title;
    const contextSummary = asString(data.contextSummary);
    const conversationId = resolveConvId(data);

    if (!workspacePath || !parentNodeRef || !title || !conversationId) {
      return { ok: false, error: '请填写子问题标题，并确保当前处于一个有效对话中。' };
    }

    const res = await service.branchSubquestion({
      workspacePath,
      parentNodeRef,
      existingChildSessionId: conversationId,
      expectedTreeId: asString(data.treeId) || undefined,
      title,
      question,
      contextSummary,
      spawnSession: false,
    });
    return { ok: true, data: res.data };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/summarize-node', async (data) => {
  try {
    const workspacePath = asString(data.workspacePath);
    const nodeRef = asString(data.nodeRef);
    const expectedTreeId = asString(data.treeId);
    if (!workspacePath || !nodeRef) {
      return { ok: false, error: '缺少 workspacePath 或 nodeRef 参数。' };
    }
    const store = new SessionTreeStore(workspacePath);
    const doc = await store.load();
    if (!doc || (expectedTreeId && doc.treeId !== expectedTreeId)) {
      return { ok: false, error: '目标问题树已变动，请刷新。' };
    }
    const node = resolveNodeRef(doc, nodeRef);
    if (!node) {
      return { ok: false, error: '未找到目标节点。' };
    }
    const session = getCurrentSession(node);
    if (!session || (session.agentType !== 'antigravity' && session.agentType !== 'codex')) {
      return { ok: true, summary: '', agent: session?.agentType ?? null, hasSession: !!session };
    }
    const sourceAdapter =
      session.agentType === 'antigravity'
        ? new AntigravityAdapter({ pluginDataDir })
        : desktopAdapter('codex', workspacePath, pluginDataDir);
    const raw = sourceAdapter.summarizeSession
      ? await sourceAdapter.summarizeSession(session.sessionId).catch(() => '')
      : '';
    return {
      ok: true,
      summary: raw.trim(),
      agent: session.agentType,
      hasSession: true,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api('/api/open-web', async (data) => {
  try {
    const workspacePath = asString(data.workspacePath);
    const treeId = asString(data.treeId);
    const nodeId = asString(data.nodeId);
    if (workspacePath) {
      await recordWorkspaceContext({ workspacePath, pluginDataDir }).catch(() => {});
    }
    const knownPaths = loadWorkspaceRegistry(pluginDataDir)
      .workspaces.map((item) => (typeof item?.workspacePath === 'string' ? item.workspacePath : ''))
      .filter(Boolean);
    const fallbackServerPaths = Array.from(
      new Set([
        resolvePath(__dirname, '..', '..', '..', '..', 'dist', 'web', 'server.mjs'),
        ...(workspacePath ? [join(workspacePath, 'dist', 'web', 'server.mjs')] : []),
        ...knownPaths.map((ws) => join(ws, 'dist', 'web', 'server.mjs')),
      ]),
    );
    const opened = await ensureAndOpenWebApp({
      workspacePath: workspacePath || undefined,
      treeId: treeId || undefined,
      nodeId: nodeId || undefined,
      fallbackServerPaths,
    });
    return { ok: true, ...opened };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

app.api(
  '/api/replay-prompt',
  async (data) => {
    try {
      const workspacePath = asString(data.workspacePath);
      const nodeRef = asString(data.nodeRef);
      if (!workspacePath || !nodeRef) {
        return { ok: false, error: '缺少参数' };
      }
      const store = new SessionTreeStore(workspacePath);
      const doc = await store.load();
      if (!doc) return { ok: false, error: '未找到问题树' };
      const node = resolveNodeRef(doc, nodeRef);
      if (!node) return { ok: false, error: '未找到节点' };
      return {
        ok: true,
        replayPrompt: buildNodeReplayPrompt(doc, node),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  'GET',
);

app.run();
