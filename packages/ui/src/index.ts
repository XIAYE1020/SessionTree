import type { QuestionNode, SessionTreeDocument } from '@session-tree/core';

/**
 * Host surface types supported by SessionTree UI (v0.2+):
 * - 'antigravity-sidecar': Aux pane UI plugin using window.sidecar.ui.toggleConversation
 * - 'mcp-app': Standard SEP-1865 MCP App iframe
 * - 'standalone-web': Local browser viewer for any CLI/IDE agent
 */
export type UiSurfaceKind = 'antigravity-sidecar' | 'mcp-app' | 'standalone-web';

export interface TreeSnapshotPayload {
  tree: SessionTreeDocument | null;
  activeSessionId?: string;
  activeNodeId?: string;
}

/**
 * Thin host bridge contract so the exact same tree visualization component
 * runs across Antigravity Sidecar, MCP App, and standalone local web viewer.
 */
export interface UiHostBridge {
  readonly surface: UiSurfaceKind;
  fetchTree(sinceRevision?: number): Promise<TreeSnapshotPayload | { changed: false; revision: number }>;
  getCurrentSessionId(): string | undefined;
  canSwitchSessionDirectly(): boolean;
  switchToNodeSession(node: QuestionNode, sessionId: string): Promise<boolean>;
  openWorkspaceFile?(relativePath: string): Promise<boolean>;
}
