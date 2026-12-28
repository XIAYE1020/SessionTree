import { resolve } from 'node:path';
import {
  ManualFallbackAdapter,
  getCurrentSession,
  sessionOpenUri,
  type NavigationGuide,
  type QuestionNode,
} from '@session-tree/core';

export { processCodexHook, type CodexHookInput } from './hook-runner.js';

export class CodexAdapter extends ManualFallbackAdapter {
  override readonly agentType = 'codex' as const;

  override getCapabilities() {
    return { ...super.getCapabilities(), canDeepLinkInMarkdown: true };
  }

  override buildNavigationGuide(
    node: QuestionNode,
    labelPrefix = '打开 Codex 对话',
    workspacePath?: string,
  ): NavigationGuide {
    const session = getCurrentSession(node, 'codex');
    const threadUri = session && sessionOpenUri('codex', session.sessionId);
    const fallbackHint = `在同一项目的新对话里发送 \`$session-tree:tree resume ${node.displayCode}\`。`;
    if (session && threadUri) {
      return {
        canDirectJump: true,
        openUri: threadUri,
        markdownLink: `[${labelPrefix} (${node.displayCode})](${threadUri})`,
        cliCommand: `codex resume ${session.sessionId}`,
        fallbackHint,
      };
    }

    // Use a stable ID even if a sibling is removed before the user opens the link.
    // Never interpolate arbitrary project text, titles or questions into shell commands.
    if (!workspacePath || !/^n_[a-f0-9]{8}$/.test(node.id)) {
      return { canDirectJump: false, fallbackHint };
    }
    const startPrompt = `$session-tree:tree resume ${node.id}`;
    const path = encodeURIComponent(resolve(workspacePath)).replaceAll('(', '%28').replaceAll(')', '%29');
    const openUri = `codex://new?path=${path}&prompt=${encodeURIComponent(startPrompt)}`;
    return {
      canDirectJump: false,
      openUri,
      markdownLink: `[在 Codex 新对话中续接 (${node.displayCode})](${openUri})`,
      cliCommand: `codex '${startPrompt}'`,
      startPrompt,
      fallbackHint,
    };
  }
}
