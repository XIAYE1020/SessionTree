# SessionTree 开发约定

除非用户另有要求，每轮完成项目修改后，默认在仓库根目录依次执行以下步骤。

1. 运行 `pnpm test` 和 `pnpm run typecheck`。测试使用临时工作区，保留用户的实际问题树和会话数据。
2. 检查通过后运行 `pnpm run build`，再用 `pnpm run install:agy` 安装到本机 Antigravity。
3. 核对安装目录中的 MCP、Hook 和 Sidecar 文件与构建产物一致。分别说明测试、安装和运行中服务的刷新结果。

## 新 Agent 适配

按 [Agent 适配开发指南](docs/agent-adapters.md) 检查分叉功能。接入「分叉子问题」按钮时，必须单独实现并测试原生 `forkSession`。每个节点最多一个当前对话。网页、侧栏和两个 MCP 入口只从所选父节点的当前对话分叉，禁止挑选历史记录。同 Agent 原生 Fork，跨 Agent 压缩当前对话后新建，无当前对话时只用节点资料。原生 Fork 失败时不能静默改用摘要。收到已有分支的自动登记通知时只绑定一次，来源为历史对话时跳过自动登记。改动 Codex 后也运行 `pnpm run install:codex` 并核对安装文件。
