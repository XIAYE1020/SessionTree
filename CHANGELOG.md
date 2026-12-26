# Changelog

All notable changes to **SessionTree** will be documented in this file.

## [0.2.0] - 2026-12-26

Initial public release of **SessionTree** — tree-structured research discussion management for AI coding and research agents (Google Antigravity first, architected for multi-agent extensibility).

### Added
- **Core Engine (`@session-tree/core`)**:
  - Single-source-of-truth `.session-tree/tree.json` schema (`schemaVersion: 1`) with atomic file persistence (`writeFileAtomic`) and revision tracking.
  - Automatic `.session-tree/TREE.md` research notebook generation with topological navigation, status badges (`🔵 active`, `🟢 resolved`, `🟡 parked`), clickable `conversation://<id>` links, and detailed per-node archival cards.
  - Consecutive sibling & subtree display-code normalization (`1` → `1.1`, `1.2`...) when deleting or adding nodes, keeping numbering gap-free.
  - Universal **Context Replay** prompt builder (`buildNodeReplayPrompt` & `buildSubquestionBootstrapPrompt`) for seamless cross-session and cross-agent resumption.
- **Antigravity Adapter & Hooks (`@session-tree/adapter-antigravity`)**:
  - `ConversationService` Connect HTTP+JSON client inheriting `projectId` & `environmentId` on child conversation creation, syncing hierarchical titles (`[1.1]`, `✅ [1.1]`, `⏸️ [1.1]`), tags, and shared `conversationGroupId`.
  - Automatic liveness reconciliation (`HTTP 404 / not_found`) that detaches user-deleted conversations while preserving node questions, context, conclusions, and project metadata.
  - Lifecycle hooks (`SessionStart` & `PreInvocation`) to inject node context into newly branched subquestion sessions and automatically sync newly resolved child conclusions back into parent sessions.
  - Native Antigravity UI **Fork** (`<fork_notice>`) auto-detection rule (`AGENTS.md`) to register forked conversations directly onto the tree.
- **MCP Server & Skills (`@session-tree/mcp-server`, `skills/`)**:
  - 8 MCP tools: `st_create_root`, `st_branch_subquestion`, `st_resolve_node`, `st_get_tree`, `st_get_node_context`, `st_bind_session`, `st_update_node`, and `st_delete_node`.
  - Built-in `/subq`, `/back`, and `/tree` slash-command skills packaged into a zero-dependency single-bundle Antigravity plugin (`plugins/antigravity/`).
- **Interactive Aux-Pane Sidebar UI (`@session-tree/ui`, `sidecars/tree_panel/`)**:
  - Persistent right-hand **SessionTree** Sidecar panel following host light/dark themes via `/preload.js`.
  - Live current-conversation highlight, one-click instant conversation switching (`toggleConversation`), in-panel root & subquestion creation, inline conclusion editing, status filtering, search, deleted-conversation badge with one-click continuation session creation, iframe-safe synchronous Context Replay clipboard copy, and automatic hot-reload on plugin updates.
