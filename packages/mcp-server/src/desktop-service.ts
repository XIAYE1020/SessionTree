import { isAbsolute, relative } from 'node:path';
import { SessionTreeStore, getCurrentSession, resolveNodeRef, type AgentAdapter, type AgentType, type SessionBinding } from '@session-tree/core';
import { AntigravityAdapter, loadWorkspaceRegistry, recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import { CodexDesktopAdapter } from '@session-tree/adapter-codex/desktop';
import { SessionTreeService, type SessionTreeServiceOptions, type ServiceResult } from './service.js';
import { switchDesktop, type Desktop, type Navigation } from './web/desktop.js';

export function desktopAdapter(host: Desktop, workspace: string, pluginDataDir?: string) {
  if (host === 'codex') return new CodexDesktopAdapter(workspace);
  const mapping = loadWorkspaceRegistry(pluginDataDir).projectToWorkspace;
  const projectId = Object.keys(mapping).find((id) =>
    typeof mapping[id] === 'string' && isAbsolute(mapping[id]!) && !relative(mapping[id]!, workspace));
  return new AntigravityAdapter({ pluginDataDir, env: { ...process.env, ANTIGRAVITY_PROJECT_ID: projectId } });
}

export interface DesktopOptions {
  pluginDataDir?: string;
  adapter?: (agent: Desktop, workspace: string) => AgentAdapter;
  navigate?: (agent: Desktop, sessionId: string) => Promise<Navigation>;
  onAntigravityActivity?: SessionTreeServiceOptions['onWorkspaceActivity'];
}

/** Shared by both MCP hosts, the sidecar and the standalone web server. */
export function desktopService(agent: Desktop, workspacePath: string, opts: DesktopOptions = {}) {
  const factory = opts.adapter ?? ((host, path) => desktopAdapter(host, path, opts.pluginDataDir));
  const adapter = factory(agent, workspacePath);
  const activity = opts.onAntigravityActivity ?? (info =>
    recordWorkspaceContext({ ...info, pluginDataDir: opts.pluginDataDir }));
  const service = new SessionTreeService(adapter, {
    onWorkspaceActivity: agent === 'antigravity' ? activity : undefined,
    sourceAdapter: (host, path) => host === 'codex' || host === 'antigravity' ? factory(host, path) : undefined,
  });

  async function open(sessionId: string): Promise<Navigation> {
    try {
      const outcome = adapter instanceof CodexDesktopAdapter ? await adapter.waitForHandoff(sessionId) : undefined;
      const navigation = await (opts.navigate ?? switchDesktop)(agent, sessionId);
      if (navigation.status === 'accepted' && outcome === 'failed') {
        return { status: 'failed', message: '已保存对话，但首轮回复未完成。请在原对话中检查错误。' };
      }
      return navigation;
    } catch {
      return { status: 'failed', message: '对话已保存，但系统未能打开客户端。请启动客户端后点“打开对话”。' };
    }
  }

  async function manage(input: {
    action: 'open' | 'restore' | 'switch'; nodeRef: string; sessionId?: string;
    expectedTreeId?: string; expectedSource?: string; nodeOnly?: boolean; contextSummary?: string;
    callerAgent?: AgentType; currentSessionId?: string;
  }): Promise<ServiceResult> {
    const params = { workspacePath, ...input };
    if (input.action === 'switch') return service.resumeNodeInNewSession({ ...params, switchAgent: true });
    if (input.action === 'restore') return service.restoreSession({ ...params, sessionId: input.sessionId ?? '' });
    const doc = await new SessionTreeStore(workspacePath).load();
    const node = doc && resolveNodeRef(doc, input.nodeRef);
    if (!doc || !node || (input.expectedTreeId && doc.treeId !== input.expectedTreeId)) {
      throw new Error('目标节点已变动，请刷新。');
    }
    const session: SessionBinding | undefined = input.sessionId
      ? node.sessions.find(s => s.status === 'historical' && s.agentType === agent && s.sessionId === input.sessionId)
      : getCurrentSession(node, agent);
    if (!session) throw new Error('该节点还没有关联此客户端的对话。');
    if (agent === 'antigravity') {
      await activity({ workspacePath, conversationId: session.sessionId, projectId: session.projectId });
    }
    const navigation = adapter.buildNavigationGuide({ ...node, sessions: [{ ...session, status: 'active' }] }, '查看对话', workspacePath);
    return { markdown: [navigation.markdownLink ?? navigation.fallbackHint, navigation.cliCommand].filter(Boolean).join('\n'),
      data: { node, session, navigation } };
  }

  return { service, adapter, open, manage };
}
