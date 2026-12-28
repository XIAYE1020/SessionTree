import type { QuestionNode, SessionTreeDocument } from './schema.js';
import { getAncestorChain } from './tree-engine.js';

/** Manual full replay can include ancestors. Automatic handoffs stay on one node. */
export function buildParentContextSummary(parent: QuestionNode, doc?: SessionTreeDocument): string {
  const records = [parent];
  if (doc && !parent.contextSummary) {
    for (const ancestor of getAncestorChain(doc, parent.id).reverse()) {
      records.push(ancestor);
      if (ancestor.contextSummary) break;
    }
  }
  return records.map(parentRecord).join('\n');
}

function parentRecord(parent: QuestionNode): string {
  return [
    `父问题：${parent.question}`,
    parent.contextSummary && `已有背景：${parent.contextSummary}`,
    parent.conclusionSummary && `当前结论或搁置说明：${parent.conclusionSummary}`,
    ...parent.notes.map((note) => `讨论笔记：${note}`),
    ...parent.references.map((ref) => `关联文件：${ref.path}`),
  ].filter(Boolean).join('\n');
}

function inheritedContext(doc: SessionTreeDocument, node: QuestionNode): string {
  const parent = node.parentId && doc.nodes[node.parentId];
  return node.contextSummary || (parent ? buildParentContextSummary(parent, doc) : '');
}

/** Bounded, local extractive summary. Only accept visible discussion text from
 * the source adapter, never tool traces, instructions, or a serialized turn. */
export function compressDiscussion(messages: { user?: string; answer?: string }[]): string {
  const recent: string[] = [];
  for (const message of [...messages].reverse()) {
    const text = (message.answer || message.user || '')
      .replace(/```[\s\S]*?(?:```|$)/g, '')
      .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '')
      .replace(/\s+/g, ' ').trim();
    if (!text || /^(?:\$session-tree:|\/(?:tree|back|subq)\b)/.test(text)) continue;
    const limit = message.answer ? 520 : 200;
    const excerpt = text.length > limit ? text.slice(0, limit - 1).replace(/[^。！？.!?]{1,100}$/, '') + '…' : text;
    recent.unshift((message.answer ? '进展：' : '需求：') + excerpt);
    if (recent.length === 4) break;
  }
  return recent.join('\n');
}

/** A handoff contains just this node's durable facts and the current discussion.
 * Do not recursively expand the ancestor chain or collect sibling branches. */
export function buildHandoffSummary(node: QuestionNode, discussion = ''): string {
  const facts = [node.contextSummary.slice(0, 700), ...node.notes.slice(-3),
    ...node.references.slice(-3).map(ref => ref.path)].filter(Boolean).join('\n').slice(0, 1100);
  return [
    '父问题：' + node.question.slice(0, 1200),
    facts && '背景与约束：' + facts,
    node.conclusionSummary && '已记录结论：' + node.conclusionSummary.slice(0, 800),
    discussion && '当前对话摘要：\n' + discussion.slice(0, 2200),
  ].filter(Boolean).join('\n');
}

export function buildSubquestionBootstrapPrompt(
  doc: SessionTreeDocument,
  childNode: QuestionNode,
): string {
  const parent = childNode.parentId && doc.nodes[childNode.parentId];
  const background = childNode.contextSummary || (parent && buildHandoffSummary(parent));
  return [background, '子问题：' + childNode.question].filter(Boolean).join('\n\n');
}

/** A deferred branch can be edited before the new thread is opened. Keep those edits. */
export function buildBoundNodePrompt(
  doc: SessionTreeDocument,
  node: QuestionNode,
): string {
  const isFreshChild = node.parentId && node.sessions.length === 1 && node.status === 'active' &&
    !node.conclusionSummary && !node.notes.length && !node.references.length && !node.childIds.length;
  return isFreshChild
    ? buildSubquestionBootstrapPrompt(doc, node)
    : buildNodeReplayPrompt(doc, node);
}

/**
 * Universal fallback ("Context Replay") prompt for continuing ANY node in a brand-new session
 * or in a different agent (Claude Code, Codex, Gemini CLI, Cursor) when the original session
 * cannot be reopened directly.
 */
export function buildNodeReplayPrompt(
  doc: SessionTreeDocument,
  node: QuestionNode,
): string {
  const ancestors = getAncestorChain(doc, node.id);
  const children = node.childIds
    .map((id) => doc.nodes[id])
    .filter((n): n is QuestionNode => Boolean(n));

  const lines: string[] = [];
  lines.push(`# 续接科研问题节点：[${node.displayCode}] ${node.title}`);
  lines.push('');
  lines.push(`- **所属课题树**：${doc.title}（节点当前状态：\`${node.status}\`）`);

  if (ancestors.length > 0) {
    const breadcrumb = [...ancestors, node]
      .map((n) => `[${n.displayCode}] ${n.title}`)
      .join(' → ');
    lines.push(`- **问题脉络**：${breadcrumb}`);
  }
  lines.push('');

  lines.push('## 核心问题');
  lines.push(node.question);
  lines.push('');

  const background = inheritedContext(doc, node);
  if (background) {
    lines.push('## 背景与约束摘要');
    lines.push(background);
    lines.push('');
  }

  if (node.notes.length > 0) {
    lines.push('## 既有讨论要点记录');
    for (const note of node.notes) {
      lines.push(`- ${note}`);
    }
    lines.push('');
  }

  if (node.conclusionSummary) {
    lines.push('## 当前已记录的结论 / 搁置说明');
    lines.push(node.conclusionSummary);
    lines.push('');
  }

  if (children.length > 0) {
    lines.push('## 下属子问题进展与结论');
    for (const child of children) {
      const icon =
        child.status === 'resolved' ? '🟢 已解决' : child.status === 'parked' ? '🟡 已搁置' : '🔵 进行中';
      const summary = child.conclusionSummary
        ? ` — 结论：${child.conclusionSummary}`
        : ' — （尚无定论）';
      lines.push(`- **[${child.displayCode}] ${child.title}**（${icon}）${summary}`);
    }
    lines.push('');
  }

  if (node.references.length > 0) {
    lines.push('## 关联文件与科研产物');
    for (const ref of node.references) {
      lines.push(`- \`${ref.path}\`${ref.label ? `：${ref.label}` : ''}`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push(
    `> 以上是从 \`.session-tree/tree.json\` 恢复的节点 \`[${node.displayCode}]\` 权威上下文，请基于这些上下文与已有子问题结论继续我们的讨论。`,
  );

  return lines.join('\n');
}
