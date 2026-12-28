# Agent 适配开发指南

**每个问题节点最多有一个当前对话。分叉先看父节点的当前对话，再比较目标 Agent。** 网页、Antigravity 侧栏、`/subq` 和 Codex 的 `$session-tree:subq` 共用 [desktopService](../packages/mcp-server/src/desktop-service.ts) 和 [SessionTreeService.branchSubquestion](../packages/mcp-server/src/service.ts)。

## 分叉规则

| 父节点的当前对话 | 子问题的目标 Agent | 执行方式 | 首条新增消息 |
| --- | --- | --- | --- |
| Codex C2 | Codex | `forkSession(C2)` | 原样发送子问题一次 |
| Codex C2 | Antigravity | 从 C2 提取摘要，再调用 `createChildSession` | 节点资料、当前进展和子问题 |
| Antigravity A2 | Antigravity | `forkSession(A2)` | 原样发送子问题一次 |
| Antigravity A2 | Codex | 从 A2 提取摘要，再调用 `createChildSession` | 节点资料、当前进展和子问题 |
| 无绑定或当前对话已删除 | 任一 | 按节点资料新建 | 父问题、已有背景和子问题 |

假设节点 1 曾经绑定 Codex C1，现在使用 Antigravity A2。即使用户正查看 C1，从节点 1 向 Codex 分叉也只压缩 A2。要从 C1 原生分叉，需要先把它恢复为当前。分叉只给新子节点绑定对话，父节点的当前对话保持不变。

界面传树 ID、稳定的父节点 ID、目标 Agent 和问题。MCP 未指定父节点时，按调用方 Agent 和 `currentSessionId` 定位当前绑定。显式指定节点后，窗口里的对话不能覆盖它。项目 ID、环境 ID 只用于确定新会话的项目归属。保留旧的手动挂载、已保存但未绑定的节点和续接链接。

## 会话与旧数据

- 继续读取 `schemaVersion: 1` 和原来的 `sessions[]`。会话用 `agentType` 与 `sessionId` 共同标识。会话状态 `active`、`historical`、`deleted` 和问题状态 `active`、`parked`、`resolved` 分开处理。
- [schema.ts](../packages/core/src/schema.ts) 对旧记录缺少的状态按 `active` 处理。有多个活跃对话时取 `boundAt` 时间最新的一条，同时间取数组中靠后的记录。无效时间排在有效时间前面。其余活跃记录转为历史，保留原顺序、角色、项目、标题及删除记录。读树不写盘，下一次正常保存时才持久化。旧客户端不认识 `historical`，请一起更新各写入端。
- [getCurrentSession](../packages/core/src/tree-engine.ts) 先确定唯一当前对话，再检查可选的 Agent 限制。查看历史只跳转。恢复历史显式提升所选记录，原当前对话转入历史。删除当前对话不自动提升任何其他记录。
- `st_manage_session` 的 `open`、`restore`、`switch` 分别用于查看、恢复和换 Agent。切换在同一节点新建对话，即使目标 Agent 有历史对话也不复用。保留编号、状态、笔记、结论和子树。创建成功才变更绑定。
- `/back` 与 `$session-tree:back` 按提交时父节点的当前对话返回链接。只有当前对话能确认已收到子节点结论。旧版按 Agent 的同步进度映射到当时的当前对话，后续按父对话标识与子节点修订号确认。浏览历史和查看其他节点资料不消耗同步进度。

## 新 Agent 必做项

1. 在 [AgentAdapter](../packages/core/src/adapter.ts) **单独实现并测试 `forkSession`**，声明 `canForkSession`。用所选父对话的精确 ID 在当前项目原生分叉。对话 ID 必须是独立的子 ID。原生接口缺失、报错、超时或返回父 ID 时，明确报错，禁止自动改用摘要新建。核对客户端是否已创建分支后再重试。
2. 实现 `createChildSession` 和 `summarizeSession`，分别测试作为目标和来源的情况。只在跨 Agent 时读取当前对话。命令可以直接提供从当前讨论提炼的 `contextSummary`。否则 [replay.ts](../packages/core/src/replay.ts) 在本机抽取近期用户需求和答复，最多四段，去掉工具记录和围栏代码，结合该节点的问题、背景、结论、近期笔记和文件路径。摘要可能含对话原句。不要自动附加同级问题、工具输出、文件正文或另一条对话的记录。读取失败先停止，用户明确选择“仅用节点资料”才传 `nodeOnly: true`。
3. **另行处理客户端原生 Fork 通知**。来源必须是父节点当前对话。传来源 `currentSessionId` 和已创建的 `existingChildSessionId`。只登记，不再 Fork、创建或投递。来源为历史或未知时跳过自动登记，用户可手动指定父节点挂载。禁止把未知来源自动绑定为根。
4. 在 [desktopService](../packages/mcp-server/src/desktop-service.ts) 注册适配器，补齐 MCP 目标枚举、两端选择器、打开链接和 CLI 命令。所有客户端调用在写锁外执行。提交时在 `SessionTreeStore.transact` 内核对原树、父节点及当前对话，并按 Agent 和子 ID 查重。通知与按钮并发时复用同一子节点。来源在操作期间变化时不覆盖用户的新选择，保留已创建的 ID 供手动挂载。
5. 成功保存后再切换。跳转失败只重开已保存的对话。网页重试同一操作复用 `requestId`。Codex CLI 传 `openDesktop: false`，用返回的 `codex resume <thread-id>` 接管。

## 已接入的客户端

| 客户端 | 原生 Fork | 新建与摘要读取 |
| --- | --- | --- |
| [Codex 桌面端和 CLI](../packages/adapters/codex/src/desktop.ts) | [App Server](https://learn.chatgpt.com/docs/app-server) 调用 `thread/fork`，取返回的 `thread.id`，用 `turn/start` 投递一次。多个线程可能共用 `thread.sessionId` | `thread/start` 后调用 `turn/start`。读取 `thread/turns/list` 的最近六轮，只提取用户文本和非进度答复 |
| [Antigravity](../packages/adapters/antigravity/src/conversation-client.ts) | `LanguageServerService.ForkConversation` 使用 `sourceCascadeId`、`forkAtStepIndex: -1`、`FORK_TARGET_CURRENT_WORKSPACE`，首问放入 `items`，绑定 `newCascadeId` | `ConversationService.CreateConversation` 的 `prompt` 投递一次。`GetCascadeTrajectory` 提取用户输入和回复 |

## Windows 下的 Codex 启动

侧栏、网页和 MCP 都通过 [cli.ts](../packages/adapters/codex/src/cli.ts) 定位可执行程序。依次检查 `SESSION_TREE_CODEX_PATH`、Codex 宿主提供的 `CODEX_APP_RUNTIME_CLI_PATH`、系统路径中的可执行文件或 npm 入口、当前用户注册的 `OpenAI.Codex` 安装包。不要写死安装包版本，也不要假设 Antigravity 继承了 Codex 终端的环境变量。

验证侧栏时，用普通 Windows 用户环境启动，排除 Codex 终端注入的路径。分别检查新建、原生 Fork、读取摘要。区分缺少可执行文件、系统拒绝执行、进程退出和账号未登录。启动失败时不能重复提交子问题。

## 验收

用临时工作区运行 `pnpm test` 和 `pnpm run typecheck`。新 Agent 须覆盖同端原生 Fork、双向跨端、匹配目标的历史记录、无当前对话、显式恢复、生成失败、重复通知、切换期间并发写入以及返回父对话。参考[旧树迁移测试](../packages/core/test/session-history.test.ts)、[网页测试](../packages/mcp-server/test/web.test.ts)、[侧栏测试](../packages/ui/test/sidecar-branch.test.ts)和 [Codex MCP 测试](../packages/mcp-server/test/codex.test.ts)。构建安装后同步刷新网页进程和插件。
