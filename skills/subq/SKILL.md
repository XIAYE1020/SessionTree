---
name: subq
description: >-
  Branch a SessionTree subquestion into an independent child conversation when
  the user invokes /subq or naturally asks in everyday language to split off a
  side question (e.g. "另开一个对话讨论…", "单独拆个子问题查一下…", "把这块分叉出去聊，别冲淡主线",
  "开个新线程验证…", "branch this into a separate subquestion").
---

# 分叉子问题（`/subq` 或自然语言分叉）

在用户执行 `/subq <子问题>`，或在本轮用日常口语明确提出**将某个旁支问题拆到独立子对话/新线程深挖**时激活。

> **防误触边界**：仅执行用户**本轮明确要求立即分叉**的请求。继承的历史消息、代码/文档引用、示例说明，或诸如「我们待会儿再讨论 X」「以后可以看看 Y」这类延后讨论的表述，**绝不**自动触发分叉。

1. 从 `<user_information>` 读取 Active Workspaces 下的 `workspacePath` 和 Conversation ID 作为 `currentSessionId`。调用 `st_get_tree`。优先使用用户指定的父节点，未指定时用 `activeNodeId`。若处于历史对话，说明该节点将使用当前对话，不自动恢复历史。未建树且主线明确时调用 `st_create_root` 登记当前主线。无法确定父节点时请用户选择。
2. 调用一次 `st_branch_subquestion`，传 `workspacePath`、稳定的 `parentNodeRef`、短标题 `title`、完整 `question` 和 `targetAgent`（默认 `antigravity`，用户指定用 Codex 时传 `codex`）。同 Agent 只提交子问题。跨 Agent 且本轮确为所选父节点当前对话时可传 `contextSummary`，其他节点让工具读取。摘要不可用时，用户明确同意仅用节点资料才传 `nodeOnly: true`。
3. 展示已绑定的子节点和 `navigation.markdownLink`。跳转失败只打开该对话。禁止重复创建、重复投递或在原生 Fork 失败后改用摘要。
4. 收到原生 `<fork_notice>` 时，确认来源为当前绑定且子对话尚未登记，传父 `currentSessionId` 和 `existingChildSessionId` 登记一次。来源为历史或未知时跳过。用户明确要求手动挂载独立对话时传 `parentNodeRef` 和 `existingChildSessionId`，省略来源 ID。
