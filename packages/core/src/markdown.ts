import type { AgentType, NodeStatus, QuestionNode, SessionTreeDocument } from './schema.js';
import { sessionOpenUri, type NavigationGuide } from './adapter.js';
import {
  computeTreeStats,
  getCurrentSession,
  hasDeletedSessionOnly,
  isSessionActive,
} from './tree-engine.js';

export function statusIcon(status: NodeStatus): string {
  switch (status) {
    case 'resolved':
      return '🟢';
    case 'parked':
      return '🟡';
    case 'active':
    default:
      return '🔵';
  }
}

export function statusLabel(status: NodeStatus): string {
  switch (status) {
    case 'resolved':
      return '已解决';
    case 'parked':
      return '已搁置';
    case 'active':
    default:
      return '进行中';
  }
}

export interface RenderTreeOptions {
  agentType?: AgentType;
  navigationFor?: (node: QuestionNode) => NavigationGuide;
  highlightNodeId?: string;
  highlightSessionId?: string;
  includeDetailedArchive?: boolean;
  rootNodeId?: string;
}

function isHighlighted(
  node: QuestionNode,
  opts: RenderTreeOptions,
): boolean {
  if (opts.highlightNodeId && node.id === opts.highlightNodeId) return true;
  if (opts.highlightSessionId) {
    return node.sessions.some(
      (s) => isSessionActive(s) && s.sessionId === opts.highlightSessionId &&
        (!opts.agentType || s.agentType === opts.agentType),
    );
  }
  return false;
}

function formatSessionLink(node: QuestionNode, text: string, opts: RenderTreeOptions): string {
  if (opts.navigationFor) {
    const nav = opts.navigationFor(node);
    return [hasDeletedSessionOnly(node) && '原对话已删除', nav.markdownLink ?? nav.fallbackHint, nav.cliCommand && `\`${nav.cliCommand}\``]
      .filter(Boolean).join(' · ');
  }
  const latest = getCurrentSession(node);
  if (!latest) {
    if (hasDeletedSessionOnly(node)) {
      return `*(⚠️ 原对话已删除 — 可在侧边栏新建续接对话或运行 \`/tree resume ${node.displayCode}\`)*`;
    }
    return '*(暂无当前对话)*';
  }
  const uri = sessionOpenUri(latest.agentType, latest.sessionId) ?? latest.openUri;
  if (uri) {
    return `[${text}](${uri})`;
  }
  return `\`${latest.agentType}:${latest.sessionId.slice(0, 8)}\``;
}

function oneLinePreview(text: string, maxLen = 110): string {
  const single = text.replace(/\s+/g, ' ').trim();
  if (single.length <= maxLen) return single;
  return `${single.slice(0, maxLen - 1)}…`;
}

/**
 * Renders the full `.session-tree/TREE.md` Markdown notebook (suitable for Git version control
 * AND clickable navigation inside Antigravity Markdown / Artifacts).
 */
export function renderTreeMarkdown(
  doc: SessionTreeDocument,
  opts: RenderTreeOptions = { includeDetailedArchive: true },
): string {
  const stats = computeTreeStats(doc);
  const lines: string[] = [];

  lines.push(`# 🌳 科研问题树：${doc.title}`);
  lines.push('');
  lines.push(
    `> 更新时间：\`${doc.updatedAt}\` | 版本：\`rev ${doc.revision}\` | 统计：🟢 已解决 ${stats.resolved} · 🔵 进行中 ${stats.active} · 🟡 已搁置 ${stats.parked}（共 ${stats.total} 个节点）`,
  );
  lines.push('');
  lines.push('## 问题拓扑导航');
  lines.push('');

  const roots = opts.rootNodeId
    ? [doc.nodes[opts.rootNodeId]].filter((n): n is QuestionNode => Boolean(n))
    : doc.rootIds
        .map((id) => doc.nodes[id])
        .filter((n): n is QuestionNode => Boolean(n));

  const visitedOrder: QuestionNode[] = [];

  function renderSubtree(node: QuestionNode, depth: number): void {
    visitedOrder.push(node);
    const indent = '  '.repeat(depth);
    const icon = statusIcon(node.status);
    const hereBadge = isHighlighted(node, opts) ? ' 👈 **当前会话**' : '';
    const link = formatSessionLink(node, '进入对话', opts);

    lines.push(`${indent}- ${icon} **[${node.displayCode}] ${node.title}**${hereBadge} — ${link}`);

    if (node.conclusionSummary.trim().length > 0) {
      const prefix = node.status === 'parked' ? '搁置说明' : '结论';
      lines.push(`${indent}  - *${prefix}*：${oneLinePreview(node.conclusionSummary)}`);
    }

    for (const childId of node.childIds) {
      const child = doc.nodes[childId];
      if (child) renderSubtree(child, depth + 1);
    }
  }

  if (roots.length === 0) {
    lines.push(`*(当前问题树为空，请使用 \`${opts.agentType === 'codex' ? '$session-tree:tree' : '/tree'} init <核心科研问题>\` 创建根问题)*`);
  } else {
    for (const root of roots) {
      renderSubtree(root, 0);
    }
  }

  if (opts.includeDetailedArchive !== false && visitedOrder.length > 0) {
    lines.push('');
    lines.push('---');
    lines.push('');
    lines.push('## 节点详细档案');

    for (const node of visitedOrder) {
      lines.push('');
      lines.push(`### ${statusIcon(node.status)} [${node.displayCode}] ${node.title}`);
      const parent = node.parentId ? doc.nodes[node.parentId] : null;
      const parentText = parent ? `\`[${parent.displayCode}]\` ${parent.title}` : '*(根节点)*';
      lines.push(
        `- **状态**：${statusLabel(node.status)} (\`${node.status}\`) | **父节点**：${parentText} | **关联会话**：${formatSessionLink(node, '点击跳转', opts)}`,
      );
      lines.push(`- **完整问题**：${node.question}`);

      for (const s of node.sessions) {
        if (s.status !== 'historical') continue;
        const uri = sessionOpenUri(s.agentType, s.sessionId);
        const label = s.agentType + ' · ' + s.boundAt;
        lines.push('- 历史对话 · ' + (uri ? '[' + label + '](' + uri + ')' : label));
      }
      if (node.contextSummary.trim()) {
        lines.push(`- **背景与约束**：${node.contextSummary}`);
      }
      if (node.notes.length > 0) {
        lines.push('- **过程笔记**：');
        for (const note of node.notes) {
          lines.push(`  - ${note}`);
        }
      }
      if (node.conclusionSummary.trim()) {
        const heading = node.status === 'parked' ? '搁置原因与重启切入点' : '沉淀结论';
        lines.push(`- **${heading}**：${node.conclusionSummary}`);
      }
      if (node.references.length > 0) {
        const refLinks = node.references
          .map((r) => `[${r.label || r.path}](../${r.path.replace(/^\.?\//, '')})`)
          .join(' , ');
        lines.push(`- **关联产物**：${refLinks}`);
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}

/**
 * Compact tree view optimized for inline agent chat responses (`/tree`).
 */
export function renderChatTreeSummary(
  doc: SessionTreeDocument,
  opts: RenderTreeOptions = {},
): string {
  return renderTreeMarkdown(doc, {
    ...opts,
    includeDetailedArchive: false,
  });
}
