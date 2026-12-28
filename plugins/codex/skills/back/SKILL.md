---
name: back
description: 用户输入 $session-tree:back 或要求用 SessionTree 保存子问题结论、搁置问题并返回父对话时使用。
---

# 写回结论并返回

仅在用户本轮明确发出返回命令或要求写回结论、搁置并返回时执行。若命令只出现在开场白、引用、示例或“稍后我会使用”的说明里，跳过以下步骤，继续讨论当前问题。

1. 在当前目录到 Git 根目录之间找到最近的 `.session-tree/tree.json`，取项目绝对路径为 `workspacePath`。使用当前 Hook 给出的 `currentSessionId`，缺失时运行 `node -p "process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID || ''"`。没有 ID 时须明确指定目标节点，禁止猜测。
2. 用 SessionTree 的 `st_get_node_context` 核对当前节点或用户指定的 `nodeRef`，传 `markChildrenSynced: false`。没有匹配的节点时请用户用 `$session-tree:tree attach <编号>` 关联对话。总结得到的结论、适用条件、证据和对父问题的影响。没有结论时不要杜撰，用户要求搁置时记录障碍和重启切入点。
3. 调用 `st_resolve_node`，传 `workspacePath`、目标节点的稳定 ID、`conclusionSummary`、`status`（解决用 `resolved`，搁置用 `parked`），有产物时用 `references` 记录项目相对路径。
4. 简要展示结论。如果有父节点，使用工具返回的 `parentNavigation.markdownLink`，包括指向 Antigravity 的链接。有 `cliCommand` 时再提供命令。只向父节点当前对话同步结论。如果是新对话链接，提示用户发送预填内容。启用 Hook 后回到父对话发言即可同步，未启用时可用 `$session-tree:tree` 查看。根节点显示整体进度即可。
