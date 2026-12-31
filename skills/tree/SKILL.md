---
name: tree
description: >-
  Initialize, inspect, navigate, attach, resume, or record notes on nodes in
  the SessionTree research question tree (.session-tree/tree.json & TREE.md).
  Activate when the user invokes /tree (including init, attach, resume, note)
  or naturally asks in everyday language to view research progress/question
  tree, start a new research tree, save discussion notes or file references to
  the current node, or bind/resume a specific question node (e.g. "看看问题树进展到哪了",
  "把这个课题建棵问题树", "把刚才这几点记到节点笔记里", "接着之前的 1.2 继续聊").
---

# Inspect and Manage the Research Question Tree (`/tree` or Natural Language)

Use this procedure when the user runs `/tree` (with or without subcommands) or naturally asks to view, initialize, record notes/references on, bind, or resume nodes in the workspace's research question tree.

## Inputs from System Context

Read directly from `<user_information>`:
- **`workspacePath`**: The active workspace root path.
- **`currentSessionId`**: The UUID under `Conversation ID`.

## Command & Natural-Language Routing

### 1. `/tree` (or "看看问题树 / 当前课题进展到哪了")
- Call `st_get_tree` with `{ workspacePath, currentSessionId }`.
- Render the returned clickable Markdown topology directly in your response so every `[进入对话](conversation://<id>)` link is clickable and `👈 当前会话` is visible.

### 2. `/tree init <topic>` (or "把这个课题建棵问题树 / 初始化研究主线")
- Formulate a concise `title` and clear `question` from the user's request (or from the current conversation if no explicit topic was given).
- Call `st_create_root` with `{ workspacePath, title, question, currentSessionId }`.
- Confirm root `[1]` is created and bound to this conversation, and mention they can branch subquestions anytime via natural language, the SessionTree panel, or `/subq <子问题>`.

### 3. `/tree attach <nodeCode>` (or "把当前对话绑到节点 1.2")
- Bind the current conversation to an existing node (e.g., `/tree attach 1.2`).
- Call `st_bind_session` with `{ workspacePath, nodeRef: "<nodeCode>", sessionId: currentSessionId }`.
- Confirm the binding and briefly align with the node's restored context.

### 4. `/tree resume <nodeCode>` (or "接着之前的 [1.2] 继续讨论")
- Used when continuing an existing/parked node (or a node from Git with no local session) inside the current new conversation via **Context Replay**.
- Call `st_bind_session` with `{ workspacePath, nodeRef: "<nodeCode>", sessionId: currentSessionId, role: "continuation" }` (which binds the session AND returns the full Context Replay briefing including ancestor context and child conclusions).
- Summarize where the node left off and continue the discussion seamlessly.

### 5. `/tree note <text>` (or "把刚才这几点记到问题树笔记里 / 关联这个产物文件")
- Call `st_update_node` with `{ workspacePath, currentSessionId, appendNotes: ["<text>"] }` (and/or `references: [{ path, label }]` when linking workspace artifacts) and confirm the update was saved to `.session-tree/TREE.md`.

## 当前对话和历史

每个节点最多一个当前对话。用 `st_get_tree` 查看 `sessions` 和 `historicalNodeId`。用户指定查看、恢复或切换 Agent 时，调用 `st_manage_session`，传 `workspacePath`、`nodeRef` 和 `targetAgent`。查看历史传 `action: open` 和已登记的 `sessionId`，只在明确要求恢复时用 `restore`。换 Agent 用 `switch`，在原节点新建对话，保留历史。CLI 传 `openDesktop: false`。保留工具返回的跳转链接。不要从历史记录推断当前会话或自动把历史对话重新绑定。
