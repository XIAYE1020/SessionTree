# Changelog

All notable changes to **SessionTree** will be documented in this file.

## [2.0.0] - 2026-12-31

Zero-friction onboarding across **Windows**, **macOS**, and **Linux** for **Antigravity**, **Codex**, and the standalone web app. Existing `schemaVersion: 1` trees remain 100% compatible with zero migration.

### Added
- **Unified Windows x64 Setup & Auto-Upgrade (`SessionTree-Setup-x64.exe`)**: Bundles the tray app, standalone web app, private Node.js runtime, and both agent plugins into one installer. Automatically stops a running older tray (`Local\SessionTree.<SID>.Stop`) and cleans up any residual `--daemon` process via `web-runtime.json` before upgrading. Provides opt-in checkboxes (auto-checked when detected) to configure Antigravity and Codex plugins bound to system Node >= 20 or the bundled `node.exe`.
- **Cross-platform CLI**. Run the [GitHub release tarball](https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz) with `npx` or install it globally with npm. The CLI bundles the web app and both plugins with no runtime dependencies. After global installation, use these commands.
  - `session-tree` starts or reuses the local server and opens the browser. Options include `--port`, `--workspace`, `--no-open`, `--foreground`, and `--isolated`.
  - `session-tree setup` configures detected Antigravity and Codex plugins. Use `setup antigravity`, `setup codex`, or `setup --all` to choose targets.
  - `session-tree doctor` checks Node.js, Antigravity connectivity, and Codex CLI, login, and marketplace status.
  - `session-tree stop` stops the background service.
- **Zero-Path Project Picker & Default Research Notebooks (M1)**:
  - Cross-platform native folder picker (`POST /api/projects/pick-folder` via PowerShell dialog on Windows, `osascript` on macOS, `zenity`/`kdialog` on Linux with graceful fallback).
  - Directory-free **Default Research Notebook** space (`%LOCALAPPDATA%\SessionTree\notebooks` / `~/.session-tree/notebooks`) initialized directly from a topic title.
  - Isolated 30-second interactive **Demo Tree** (`POST /api/demo`) and 3-step onboarding bar on first launch.
- **Visual Client Doctor & One-Click Repair Center (M2)**:
  - Live `POST /api/agents/doctor` & `POST /api/agents/setup` routes and web header status pill.
  - Persistent managed plugin staging under `<appDataDir>/plugins` so Codex local marketplaces never break when temporary download folders are deleted.
  - Automatic fallback to bundled `node.exe` on Windows when system Node.js 20+ is absent, with proper quoting for Windows `cmd /c` (Antigravity) and PowerShell `&` pipeline invocation (Codex).
- **Commandless Daily Workflow & Panel-to-Web Deep Link (M3)**:
  - Inline conclusion prompt when switching a node to `resolved` or `parked`, with zero-token draft extraction via `adapter.summarizeSession` and cross-agent session title prefix synchronization (`✅` / `⏸️`).
  - **Web Map** button (`🌐 网页导图`) in the Antigravity panel that discovers or silently starts the local web server (`web-runtime.json`) and focuses the active project and node.
  - Enhanced natural-language triggers in Antigravity and Codex skills while keeping `/subq`, `/back`, `/tree`, and `$session-tree:*` 100% compatible.

### Fixed
- Workspace links can select registered projects. Opening an unfamiliar path requires confirmation in the project picker, which also lets users revisit the sample project.
- Windows Setup can replace the private Node.js runtime while a client MCP process is using it. The tray restores its port record if a temporary server removes it.
- The npm CLI stores the background service outside the npm cache and restarts older daemons on their original port. The package includes third-party notices and checks its contents before packing.

## [1.0.0] - 2026-12-30

SessionTree now shares one project tree across Codex desktop and CLI, the Antigravity panel, and the standalone web app. Existing trees keep `schemaVersion: 1` and need no manual migration.

### Added
- A standalone Windows x64 setup with a private Node.js runtime, a prebuilt ZIP for both agent plugins and the foreground web server, SHA-256 checksums, and linked Chinese and English READMEs.
- A Windows tray app with desktop and Start menu shortcuts, optional background launch at sign-in, and restoration of the last project and question. Closing browser tabs leaves the service running. Exiting the tray lets active requests and first turns finish.
- The web app and Antigravity panel share list and mind map views, theme support, and icons for each node's current Agent. The panel can also attach the active conversation, follow the host selection, and preview linked files.
- A local web app at `pnpm run web` with project selection, tree and map views, search, per-node drafts, and editing. Select a parent and send a question to Codex or Antigravity. The app saves the conversation binding before requesting a desktop switch, so retrying a jump does not duplicate the conversation.
- Support for Codex desktop and CLI via `pnpm run install:codex`. The local plugin includes three skills, nine MCP tools, desktop links, CLI commands, and optional context and conclusion hooks.
- Each question now has one current conversation and retains older bindings as history. Legacy v1 trees select the most recent active binding on read. Opening history leaves the current binding unchanged.
- The web app, panel, and both MCP hosts use the selected parent's current conversation. Same-agent branches use native Fork. Cross-agent branches and agent switches use a bounded summary of the current discussion. A switch keeps the same node. Repeated native fork notices reuse the existing child.

### Fixed
- Opening another tab or completing a slow request no longer overwrites a newer selection. The project picker discovers newly registered trees and skips unavailable folders.
- The tray handles an occupied port and exit requests during startup. Reopening during shutdown waits for the previous service to finish.
- The Antigravity panel, web server and MCP hosts can locate the Windows Store Codex CLI without inheriting the Codex terminal's PATH. Launch errors distinguish a missing executable from a sign-in problem.
- Projects opened in the web app now appear in the Antigravity workspace picker. The panel and hooks follow live conversation bindings even when the host reports `scratch`. Manual browsing no longer overwrites the binding.
- Host-specific thread lookup and deletion checks keep Codex and Antigravity sessions separate. Only the current parent conversation acknowledges child conclusions.
- Retry transient Windows errors when concurrent processes reclaim a crashed writer's lock.
- MCP, Sidecar and hook processes now serialize updates to the same workspace, including Markdown export. A crashed local writer's lock can be reclaimed.
- Concurrent consumers acknowledge only the child conclusions they read. Whole-tree replacements now require the original snapshot via `save(next, original)`. Use `transact()` for edits.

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
