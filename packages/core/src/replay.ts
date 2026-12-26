import type { QuestionNode, SessionTreeDocument } from './schema.js';
import { getAncestorChain } from './tree-engine.js';

/**
 * Generates the initial user message sent automatically into a newly spawned child conversation
 * (or pasted manually when running offline / in an agent without programmatic session creation).
 */
export function buildSubquestionBootstrapPrompt(
  doc: SessionTreeDocument,
  childNode: QuestionNode,
): string {
  const ancestors = getAncestorChain(doc, childNode.id);
  const parent = ancestors[ancestors.length - 1];

  const lines: string[] = [];
  lines.push(`# 科研子问题讨论：[${childNode.displayCode}] ${childNode.title}`);
  lines.push('');

  if (ancestors.length > 0) {
    const breadcrumb = [...ancestors, childNode]
      .map((n) => `[${n.displayCode}] ${n.title}`)
      .join(' → ');
    lines.push(`- **所属课题树**：${doc.title}`);
    lines.push(`- **问题脉络**：${breadcrumb}`);
    lines.push('');
  }

  if (childNode.contextSummary) {
    lines.push('## 父问题背景与已知约束');
    lines.push(childNode.contextSummary);
    lines.push('');
  }

  // Include resolved sibling conclusions if any exist, preventing redundant work
  if (parent) {
    const resolvedSiblings = parent.childIds
      .map((id) => doc.nodes[id])
      .filter(
        (n): n is QuestionNode =>
          Boolean(n) && n!.id !== childNode.id && n!.conclusionSummary.trim().length > 0,
      );

    if (resolvedSiblings.length > 0) {
      lines.push('## 相关兄弟子问题已有结论（供参考）');
      for (const sib of resolvedSiblings) {
        const tag = sib.status === 'resolved' ? '已解决' : '已搁置';
        lines.push(`- **[${sib.displayCode}] ${sib.title}（${tag}）**：${sib.conclusionSummary}`);
      }
      lines.push('');
    }
  }

  lines.push('## 当前子问题目标');
  lines.push(childNode.question);
  lines.push('');
  lines.push('---');
  lines.push(
    '> 请聚焦于上述子问题展开分析与推导，给出清晰的思路、初步判断或需要进一步澄清的关键点。（讨论结束得出结论或决定搁置时，我将使用 `/back` 将结论沉淀回问题树并返回父问题。）',
  );

  return lines.join('\n');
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

  if (node.contextSummary) {
    lines.push('## 背景与约束摘要');
    lines.push(node.contextSummary);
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
