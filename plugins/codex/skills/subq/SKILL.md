---
name: subq
description: 用户输入 $session-tree:subq 或明确要求用 SessionTree 在独立对话中分叉子问题时使用。
---

# 分叉子问题

仅处理用户本轮明确提出的新分叉请求。继承的消息、引用和示例不触发再次分叉。

1. 从当前工作区向上找到最近的 `.session-tree/tree.json`，最远到 Git 根目录。取项目绝对路径 `workspacePath`。使用本轮 Hook 的 `currentSessionId`，缺失时运行 `node -p "process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID || ''"`。不猜测线程 ID。
2. 调用 `st_get_tree`。用户指定节点优先，其次使用 `activeNodeId`。若当前对话属于 `historicalNodeId`，告诉用户该节点将使用当前对话，不能自动恢复历史。没有问题树且主线明确时用 `st_create_root` 登记当前主线。无法确定父节点时请用户选择。
3. 调用一次 `st_branch_subquestion`。传项目路径、`parentNodeRef`、短标题、完整 `question` 和目标 `targetAgent`（默认 `codex`，可选 `antigravity`）。CLI 传 `openDesktop: false`。同 Agent 原生 Fork 只发送子问题。跨 Agent 且本轮确为父节点当前对话时，可传从当前讨论提炼的 `contextSummary`。其他节点由工具读取。只有用户明确要求挂载已有独立子对话时才传 `existingChildSessionId`。
4. 展示子节点编号和 `navigation.markdownLink`，CLI 给出实际返回的 `navigation.cliCommand`。工具已创建并绑定子对话，禁止再次创建或重复发送问题。切换失败只打开已保存的对话。原生 Fork 失败报告原因，禁止回退为摘要。跨 Agent 摘要不可用时，用户明确同意仅用节点资料才重试并设置 `nodeOnly: true`。
