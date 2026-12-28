# 🌳 SessionTree

**用问题树管理科研讨论。在独立网页里选择父问题，交给 Codex 或 Antigravity 继续。**

做科研讨论时，我们经常在主线推进过程中被某个引理、边界条件或实验异常吸引——如果在同一个对话里一路追问下去，主线上下文很快就会被旁支细节淹没，也很难再干净地回到最初的问题。

**SessionTree** 把这些讨论组织成一棵问题树。可以从[独立网页](#独立网页版)发起讨论，也可以用 Antigravity 的 `/subq` 或 Codex 的 `$session-tree:subq` 分叉子问题。讨论完用 `/back` 或 `$session-tree:back` 写回结论，回到父问题继续。

每个问题节点最多只有一个当前对话，旧对话保留在历史中。只要打开同一个项目目录，两端就能读写 `.session-tree/tree.json` 中的问题、背景、笔记和结论。每次更新都会生成一份可浏览的 `.session-tree/TREE.md`。

---

## ✨ 核心特性（v0.2.0）

- **独立网页版**可以切换项目，用列表或导图浏览问题树。从任意节点分叉，选择 Agent，自动发送子问题并打开新对话。
- **同一 Agent 用原生 Fork**。网页、侧栏和两个客户端的分叉命令都从父节点当前对话继承历史，只发送新问题。跨 Agent 时压缩当前讨论，再新建对话。
- **Antigravity 侧栏**会高亮当前对话。点击节点即可切换对话，也可以在面板里新建根问题、分叉子问题、筛选状态、搜索、编辑结论或预览关联文件。
- Antigravity 内还可以用 `/subq <子问题>`、右侧 **SessionTree 面板**或原生 **Fork** 按钮分叉。
- **已删除对话自动巡检与一键续接**：面板后台（及 `/tree` 工具）自动通过 `ConversationService` 巡检各节点绑定的对话存活状态。一旦用户主动删除了某个对话，自动解绑失效链接并同步更新 `.session-tree/tree.json` 与 `.session-tree/TREE.md`，**完整保留问题节点、背景与沉淀结论**；面板上自动标注 `⚠️ 对话已删除`，支持点击**「一键新建续接对话」**（自动载入完整上下文重放并跳转）或**「手动删除节点」**（删节点后同级编号自动紧凑重排不跳号）。
- **零上下文污染的子问题分叉**：父对话只保留主线脉络与子问题的最终结论，冗长的中间推导留给子对话。
- **自动继承工程与会话分组**：基于 Antigravity 本地 `ConversationService` 接口，新建子对话自动继承父对话的 `projectId` 与 `environmentId`，自动为标题加上 `[1.1]`、`✅ [1.1]` 层级状态前缀，并归入同一 `conversationGroupId`。
- **无感跨对话结论同步**：内置轻量 `SessionStart` 与 `PreInvocation` 生命周期钩子，从子问题切回父对话发言时自动注入下属子问题的最新结论。
- **Git 友好的科研笔记导出**：每次树状态更新自动重生成 `.session-tree/TREE.md`，包含全局拓扑导航与每个节点的详细科研档案。
- **Codex 桌面端与 CLI** 共用本地插件。桌面端可以打开已有对话或预填续接消息，CLI 可以从项目目录运行续接命令。

---

## 🚀 安装方法

### 环境要求
- **Node.js** `>= 20`
- **pnpm** `>= 9`
- Antigravity 或支持 `codex plugin marketplace add` 和 `codex plugin add` 的 Codex CLI。安装到 Codex 桌面端也需要本地 CLI。

### 独立网页版

在仓库根目录首次运行以下命令。已经完成安装和构建时，只需运行最后一条。

```bash
pnpm install
pnpm run build
pnpm run web
```

打开 [SessionTree 本地网页](http://127.0.0.1:3721/)。前台运行时请保留终端，按 `Ctrl+C` 停止服务。

1. 点顶部项目名，选已有项目或输入本机文件夹的绝对路径。空项目可以先点「新建根问题」，这一步只建节点。
2. 在列表或导图上选中任意父节点。即使父节点已解决、还没绑定对话，或来自另一个 Agent，也可以继续分叉。
3. 输入完整子问题，选 **Codex** 或 **Antigravity**。按钮下方会提示用原生 Fork 还是带入背景摘要。点「创建并切换」或按 `Enter`，用 `Shift+Enter` 换行。每个节点在当前页面内单独保留草稿。
4. 网页会选中新节点。若客户端没有切到前台，在详情里点「打开 Codex」或「打开 Antigravity」即可重试跳转，不会再发一次问题。

| 目标 | 如何准备 | 发出子问题后 |
| --- | --- | --- |
| Codex 桌面端 | 安装桌面端和支持 `app-server` 的 Codex CLI，确认 `codex` 命令可用且已登录。下方的本地插件提供树命令和回写能力 | 网页在所选项目中分叉或新建线程，发送子问题，等首轮完成后用 `codex://threads/…` 打开。最多等 15 秒，较长的回复会继续生成。首轮不会代你批准操作，需要授权的步骤请在桌面端继续 |
| Antigravity | 安装本次构建的插件，启动客户端并打开 **SessionTree** 侧栏。建议先在 Antigravity 打开对应项目 | 插件创建并发送新对话，侧栏负责切换。面板关闭时，跳转请求会保留 45 秒。已有父对话或项目映射时沿用其项目归属 |

网页会把启动目录和手动添加的项目登记到 Antigravity 的 SessionTree 侧栏。下拉框里的 🌳 表示该目录已有问题树。切换到已绑定的 Antigravity 对话，侧栏会按问题树里的绑定定位节点，即使客户端报告的工作区是 `scratch`。在下拉框里手动查看其他项目不会更改绑定，切换对话后会恢复自动定位。

网页默认显示启动目录和 Antigravity 中已登记且有问题树的项目。可以重复指定 `--workspace`，用 `--isolated` 关闭自动发现，用 `--port` 更换端口。例如在 Windows 下运行

```powershell
pnpm run web --workspace="D:\Projects\Research" --isolated --port=3722
```

服务仅监听 `127.0.0.1`。请只打开可信的项目。网页直接读写项目中的 `.session-tree`，浏览和编辑不向 Agent 发消息。

**分叉只看所选父节点的当前对话。** 假设节点 1 以前用 Codex，现在用 Antigravity。选 Antigravity 会从当前对话原生 Fork，只发送新问题。选 Codex 会从当前 Antigravity 对话提取摘要，在 Codex 中新建子对话。以前的 Codex 记录留在历史中。父节点没有当前对话时，直接用节点资料新建。原生 Fork 失败时保留草稿，不自动改发摘要。

**在同一节点换 Agent** 用节点详情中的“切换到”。成功后原对话进入历史，节点编号、子树、状态和结论保持不变。“查看”只打开历史对话。“恢复为当前”才会改变下次分叉的来源。切换窗口失败时点“打开”即可，不需要再创建。

**跨 Agent 会传什么？** 工具在本机从当前对话的近期用户需求和回答中抽取最多四段文字，可能包含原句，再结合该节点的问题、背景、结论、笔记和文件路径。不会自动附带同级问题或读取关联文件正文。对话命令也可以直接提供提炼过的摘要。无法读取时可以重试，或明确选择“仅用节点资料”。

**升级旧项目** 无需手工迁移。若有多条活跃绑定，按绑定时间选最新一条，时间相同取列表中靠后的记录。旧的删除标记保留。读取不改文件，下一次正常保存时才写入历史状态。升级后请刷新网页服务和两个插件，避免旧版本读取到不认识的历史状态。

### 安装到 Codex 桌面端和 CLI

在 Windows 上，Antigravity 侧栏和网页可以直接使用 Microsoft Store 版 Codex 自带的 CLI。即使普通终端里找不到 `codex`，也无需为侧栏另外安装一份。自定义安装目录可通过 `SESSION_TREE_CODEX_PATH` 指定 `codex.exe` 的绝对路径，设置后重启对应宿主。

在仓库根目录运行以下命令。桌面端和 CLI 使用同一个 `CODEX_HOME` 时只需装一次。

```bash
pnpm install
pnpm test
pnpm run typecheck
pnpm run build
pnpm run install:codex
```

安装脚本把本仓库的 `plugins/` 注册为本地插件源 `session-tree-local`，安装并校验 `session-tree`。更新代码后重新构建、安装即可。请保留插件源目录以便更新。首次使用请新开一个 Codex 对话，CLI 重新启动即可。

需要自动同步时，在桌面端的 Hook 设置或 CLI 的 `/hooks` 中审核 SessionTree 的 `SessionStart` 和 `UserPromptSubmit`。安装脚本不会代替你信任 Hook。未经审核也能通过技能和 MCP 手动操作。[Codex Hook 使用说明](https://learn.chatgpt.com/docs/hooks)

| 在 Codex 对话里输入 | 效果 |
| --- | --- |
| `$session-tree:tree init 这个实验为什么不稳定？` | 创建根问题并关联当前线程 |
| `$session-tree:subq 从 1 分叉，改变随机种子会怎样？` | 在指定父节点下创建子问题，返回桌面端链接和终端命令 |
| `$session-tree:back` 或 `$session-tree:back 先搁置，等补齐数据` | 写回结论或搁置原因，给出返回父问题的方式 |
| `$session-tree:tree` | 看树、当前节点和子问题进展 |
| `$session-tree:tree resume 1.1` | 在新对话里载入节点的背景、笔记和结论，适合从 Antigravity 切到 Codex |
| `$session-tree:tree attach 1.1` | 把已有对话关联到节点 |
| `$session-tree:tree note 记录实验条件` | 在当前节点追加笔记 |

**桌面端** 用本机 Codex App Server 创建、投递并绑定新线程，然后请求打开已保存的对话。网页和命令走同一套逻辑。

**CLI** 使用返回的 `codex resume <线程 ID>` 进入同一个子线程。旧项目中尚未绑定的节点仍可在新对话用 `$session-tree:tree resume <编号>` 续接。

**混合使用**时，两端共用 `.session-tree/tree.json` 和 `TREE.md`。返回父问题时以父节点当前对话为准。启用 Hook 后，只有该对话会自动收到子节点新结论。历史对话不消耗同步进度。

### 一键构建并安装到 Antigravity

```bash
# 1. 安装依赖
pnpm install

# 2. 运行测试与构建零依赖插件包（输出至 plugins/antigravity/）
pnpm test
pnpm run build

# 3. 一键安装到本机 Antigravity 插件目录 (~/.gemini/config/plugins/session-tree)
pnpm run install:agy
```

> **Windows 手动复制方式（可选）**：构建完成后，也可直接将 `plugins/antigravity` 目录复制为 `%USERPROFILE%\.gemini\config\plugins\session-tree`。
>
> 安装完成后，Antigravity 会自动发现并启用 `SessionTree` 插件（无需手动修改 `config.json`）。在聊天中点击 `[SessionTree](customization://session-tree)` 即可打开插件管理页查看状态。

---

## 📖 Antigravity 使用流程

### 1. 开启主线问题（或讨论中途随时分叉）
在任意工作区对话中输入：
```text
/tree init 稀疏注意力在长序列 PDE 求解中的收敛阶分析
```
> 💡 **懒人友好**：如果你在普通对话里已经聊了很久才想分叉子问题，**无需提前运行 `/tree init`**——直接输入 `/subq` 时，SessionTree 会自动先把当前主线登记为根节点 `[1]`，再分叉 `[1.1]`！

### 2. 遇到旁支子问题：三种分叉方式任选
- **方式 A（对话命令 `/subq`）**：
  ```text
  /subq 每步低秩截断误差在 T 步自回归推进后是否会指数放大？
  ```
  Agent 会从当前对话原生 Fork，创建节点 `[1.1]`，向子对话发送问题并返回跳转链接。
- **方式 B（右侧 SessionTree 面板直接分叉）**：选中任意父节点，在节点详情顶部点击 **「🌿 分叉子问题」**。输入问题，按 **Enter** 或点击 **「创建并切换」** 即可进入新对话。用 **Shift+Enter** 换行。
  - 无需先切回父对话。面板从完整问题生成短标题，默认使用父节点当前 Agent，也可以选择另一个 Agent。
  - 若当前对话还未绑定，仍可用 **「将当前对话挂为子问题」** 把它加入树中。
- **方式 C（原生界面 Fork 自动同步）**：直接点击 Antigravity 聊天界面原生的 **Fork** 按钮分叉对话并提出新子问题，Agent 会自动检测 `<fork_notice>` ，只在来源是节点当前对话时登记一次。

### 3. 子问题讨论完毕：沉淀结论并返回父问题 `/back`
在子对话中推导出结论后输入：
```text
/back
```
（若决定暂不深究，可输入 `/back 暂缓，待二维基准实验完成后再评估` 将节点标为 `🟡 已搁置`。）

Agent 会提炼结构化结论与产出的脚本/笔记路径写回 `.session-tree/tree.json` 与 `.session-tree/TREE.md`，将子对话标题更新为 `✅ [1.1] ...`，并给出返回链接：
> ↩️ **[点击回到父问题继续主线 [1] 稀疏注意力...](conversation://...)**

点击链接切回父对话，直接说 *“基于 1.1 的结论，我们继续分析边界层”* 即可——父对话已通过钩子自动同步了 `[1.1]` 的最新结论！

### 4. 查看全局问题树与其它常用命令 `/tree`
- `/tree`：在对话中输出带状态颜色图标（🟢 已解决 / 🔵 进行中 / 🟡 已搁置）、`👈 当前会话` 标记与可点击 `conversation://` 链接的问题树；
- `/tree attach 1.2`：将当前已有对话手动绑定到节点 `[1.2]`；
- `/tree resume 1.3`：在全新对话（或其他不支持跳回原会话的 Agent）中通过**上下文重放**恢复节点 `[1.3]` 的完整脉络并续接讨论；
- `/tree note <阶段性发现>`：不结束当前节点，随手往当前节点档案里追加一条过程笔记。

- **面板内「📋 复制重放上下文」**：在右侧面板选中任意节点即可一键复制该节点完整的结构化上下文（含问题脉络、背景、笔记、已有子问题结论与关联产物），可直接粘贴到任意新对话或其他 AI 工具中无缝续接。

---

## 🏗️ 分层架构与目录结构

```mermaid
flowchart LR
    Skills["Skills & Hooks (/subq, /back, /tree)"] --> MCP["@session-tree/mcp-server (st_* tools)"]
    MCP --> Core["@session-tree/core (.session-tree/tree.json & TREE.md)"]
    MCP --> Adapter["AgentAdapter 接口"]
    Adapter --> Agy["@session-tree/adapter-antigravity (ConversationService)"]
    Adapter --> Codex["@session-tree/adapter-codex (Desktop / CLI)"]
    Web["独立网页 (127.0.0.1)"] --> Service["SessionTreeService"]
    UI["Antigravity Sidecar"] --> Service
    Service --> Core
    Service --> Adapter
```

```text
SessionTree/
├── packages/
│   ├── core/                   # 核心数据层：Zod Schema、原子 JSON 存储、树引擎、Markdown 导出、上下文重放
│   ├── adapters/
│   │   ├── antigravity/        # Antigravity ConversationService 客户端与生命周期钩子
│   │   └── codex/              # Codex app-server、桌面端链接、CLI 命令和生命周期钩子
│   ├── mcp-server/             # 共享树服务、MCP 工具和本机 HTTP 服务 (src/web)
│   └── ui/                     # 独立网页 (web) 和 Antigravity Sidecar 后端
├── skills/                     # Skill 源文件（subq / back / tree）
├── plugins/
│   ├── antigravity/            # Antigravity 插件、Sidecar 和构建产物
│   └── codex/                  # Codex 本地插件、技能、MCP 和 Hook
└── scripts/                    # esbuild 单文件打包与一键安装脚本
```

### 新 Agent 适配

接入新 Agent 时请按[分叉与会话适配开发指南](docs/agent-adapters.md)分别实现原生 Fork、跨 Agent 新建对话和已有分支登记。网页、侧栏、Antigravity 和 Codex 命令复用 `SessionTreeService.branchSubquestion` 的判断。

### MCP 工具清单

| 工具名 | 说明 |
| :--- | :--- |
| `st_create_root` | 初始化问题树并创建根问题节点（如 `[1]`），自动绑定当前会话并同步标题与分组 |
| `st_branch_subquestion` | 从当前对话分叉或跨 Agent 摘要新建，返回已绑定的对话链接 |
| `st_manage_session` | 查看当前或历史对话、恢复历史为当前、在原节点切换 Agent |
| `st_resolve_node` | 将节点标记为 `resolved` 或 `parked`，写回结论摘要与关联产物路径，返回父对话跳转链接 |
| `st_get_tree` | 读取整棵问题树或指定子树的拓扑状态与可点击跳转视图 |
| `st_get_node_context` | 读取指定节点的完整祖先脉络、子节点结论与跨 Agent 上下文重放 Prompt |
| `st_bind_session` | 将当前对话关联至已有树节点 |
| `st_update_node` | 修改节点标题、问题描述、状态（含重开为 `active`）、过程笔记或关联产物文件 |
| `st_delete_node` | 从问题树中手动移除指定节点（及其下属子节点），并自动将同级及子树编号重排为连续无断号序列 |

---

## 🗺️ 版本路线图

- [x] **v0.1**：核心数据层、MCP 服务器、`/subq` · `/back` · `/tree` Skill 命令、父子结论自动同步 Hook、可点击跳转的 `.session-tree/TREE.md` 导出、Antigravity 一键安装插件包。
- [x] **v0.2**：基于 Antigravity UI Plugin Sidecar 的右侧常驻交互式问题树面板（点击节点秒切对话、当前会话实时高亮、已删除对话自动巡检解绑与一键新建续接对话）。
- [x] Codex 桌面端与 CLI 共用本地插件、问题树、跨对话结论同步和上下文续接。
- [x] 独立网页版支持从任意节点分叉到 Codex 或 Antigravity，自动发送问题并切换对话。
- [ ] 适配 Claude Code、Gemini CLI、Cursor 等更多 Agent。

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
