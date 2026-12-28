---
name: tree
description: >-
  Initialize, inspect, navigate, attach, or resume nodes in the SessionTree
  research question tree (.session-tree/tree.json & TREE.md). Activate when the
  user invokes /tree (including subcommands like init, attach, resume, note) or
  asks to see the question tree overview or bind a conversation to a node.
---

# Inspect and Manage the Research Question Tree (`/tree`)

Use this procedure when the user runs `/tree` or asks to view, initialize, bind, or resume nodes in the workspace's research question tree.

## Inputs from System Context

Read directly from `<user_information>`:
- **`workspacePath`**: The active workspace root path.
- **`currentSessionId`**: The UUID under `Conversation ID`.

## Subcommand Routing

### 1. `/tree` (no arguments — view the tree)
- Call `st_get_tree` with `{ workspacePath, currentSessionId }`.
- Render the returned clickable Markdown topology directly in your response so every `[进入对话](conversation://<id>)` link is clickable and `👈 当前会话` is visible.

### 2. `/tree init <topic or root question>`
- Formulate a concise `title` and clear `question` from the user's argument (or from the current conversation if no argument was given).
- Call `st_create_root` with `{ workspacePath, title, question, currentSessionId }`.
- Confirm root `[1]` is created and bound to this conversation, and remind the user they can branch subquestions anytime with `/subq <子问题>`.

### 3. `/tree attach <nodeCode>`
- Bind the current conversation to an existing node (e.g., `/tree attach 1.2`).
- Call `st_bind_session` with `{ workspacePath, nodeRef: "<nodeCode>", sessionId: currentSessionId }`.
- Confirm the binding and briefly align with the node's restored context.

### 4. `/tree resume <nodeCode>`
- Used when continuing an existing/parked node (or a node from Git with no local session) inside the current new conversation via **Context Replay**.
- Call `st_bind_session` with `{ workspacePath, nodeRef: "<nodeCode>", sessionId: currentSessionId, role: "continuation" }` (which binds the session AND returns the full Context Replay briefing including ancestor context and child conclusions).
- Summarize where the node left off and continue the discussion seamlessly.

### 5. `/tree note <text>` (or updating status/references)
- Call `st_update_node` with `{ workspacePath, currentSessionId, appendNotes: ["<text>"] }` and confirm the note was saved to `.session-tree/TREE.md`.

## 当前对话和历史

每个节点最多一个当前对话。用 `st_get_tree` 查看 `sessions` 和 `historicalNodeId`。用户指定查看、恢复或切换 Agent 时，调用 `st_manage_session`，传 `workspacePath`、`nodeRef` 和 `targetAgent`。查看历史传 `action: open` 和已登记的 `sessionId`，只在明确要求恢复时用 `restore`。换 Agent 用 `switch`，在原节点新建对话，保留历史。CLI 传 `openDesktop: false`。保留工具返回的跳转链接。不要从历史记录推断当前会话或自动把历史对话重新绑定。
