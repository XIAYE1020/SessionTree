# 🌳 SessionTree

**面向科研讨论的「问题树」会话分叉与脉络管理工具（优先适配 Google Antigravity，架构原生面向多 Agent 扩展）**

做科研讨论时，我们经常在主线推进过程中被某个引理、边界条件或实验异常吸引——如果在同一个对话里一路追问下去，主线上下文很快就会被旁支细节淹没，也很难再干净地回到最初的问题。

**SessionTree** 将你的科研讨论组织成一棵结构化的**问题树**：
- **一节点一对话**：树上的每个问题节点对应一个独立的 Antigravity 对话；
- **`/subq` 一键分叉子问题**：讨论中遇到旁支问题，一键自动提炼父问题背景、继承当前工程归属并开启独立子对话，点击链接即可切过去深挖；
- **`/back` 沉淀结论回主线**：子问题讨论完（或决定暂时搁置），一键将结构化结论写回节点并获得跳回父对话的链接——**切回父对话继续发言时，父对话会自动获知子问题刚沉淀的新结论，无需手动复制粘贴**；
- **数据即唯一权威源（Single Source of Truth）**：所有问题、背景摘要、结论摘要、关联产物与会话绑定均原子化存储在工作区 `.session-tree/tree.json`，并自动渲染为 `.session-tree/TREE.md`（可直接提交到 Git 作为可追溯的科研脉络笔记，内嵌 `conversation://<id>` 点击即跳）。即使更换设备或跨 Agent 协作，也可通过**上下文重放（Context Replay）**在任意新会话无缝续接。

---

## ✨ 核心特性（v0.2.0）

- **右侧栏常驻交互式问题树面板（UI Plugin Sidecar）**：无需在聊天框输入 `/tree`，直接在右侧辅助面板实时查看整棵问题树、自动高亮当前所在对话节点、点击任意节点毫秒级切换对话（`toggleConversation`），并支持在面板内直接新建根问题/分叉子问题、筛选状态、搜索、编辑结论或预览关联产物文件。
- **三种灵活的子问题分叉方式**：支持在对话中输入 `/subq <子问题>`、在右侧 **SessionTree 面板**点击「🌿 分叉子问题」，或直接点击 Antigravity 原生界面上的 **Fork** 按钮（自动识别 `<fork_notice>` 同步登记为子节点）。
- **已删除对话自动巡检与一键续接**：面板后台（及 `/tree` 工具）自动通过 `ConversationService` 巡检各节点绑定的对话存活状态。一旦用户主动删除了某个对话，自动解绑失效链接并同步更新 `.session-tree/tree.json` 与 `.session-tree/TREE.md`，**完整保留问题节点、背景与沉淀结论**；面板上自动标注 `⚠️ 对话已删除`，支持点击**「一键新建续接对话」**（自动载入完整上下文重放并跳转）或**「手动删除节点」**（删节点后同级编号自动紧凑重排不跳号）。
- **零上下文污染的子问题分叉**：父对话只保留主线脉络与子问题的最终结论，冗长的中间推导留给子对话。
- **自动继承工程与会话分组**：基于 Antigravity 本地 `ConversationService` 接口，新建子对话自动继承父对话的 `projectId` 与 `environmentId`，自动为标题加上 `[1.1]`、`✅ [1.1]` 层级状态前缀，并归入同一 `conversationGroupId`。
- **无感跨对话结论同步**：内置轻量 `SessionStart` 与 `PreInvocation` 生命周期钩子，从子问题切回父对话发言时自动注入下属子问题的最新结论。
- **Git 友好的科研笔记导出**：每次树状态更新自动重生成 `.session-tree/TREE.md`，包含全局拓扑导航与每个节点的详细科研档案。
- **跨 Agent 通用兜底**：核心数据层与宿主完全解耦，未来接入 Claude Code、Codex、Gemini CLI、Cursor 时可直接共享同一份 `.session-tree/tree.json`。

---

## 🚀 安装方法

### 环境要求
- **Node.js** `>= 20`
- **pnpm** `>= 9`
- **Google Antigravity** 桌面端 / IDE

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

## 📖 使用流程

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
  Agent 会自动提炼当前父问题的假设、符号约定与边界约束，创建节点 `[1.1]` 并拉起独立子对话（后台自动投递结构化背景开场），返回可点击跳转链接。
- **方式 B（右侧 SessionTree 面板直接分叉）**：在右侧面板选中任意父节点，点击 **「🌿 分叉子问题」** 填写标题与问题即可一键创建并自动切入新对话。
- **方式 C（原生界面 Fork 自动同步）**：直接点击 Antigravity 聊天界面原生的 **Fork** 按钮分叉对话并提出新子问题，Agent 会自动检测 `<fork_notice>` 并将其登记挂载到父对话节点之下。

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
    Adapter --> Future["Claude Code / Codex / Gemini CLI / Cursor (v0.3+)"]
    UI["@session-tree/ui (v0.2 Sidecar 树面板 / Web Viewer)"] --> Core
```

```text
SessionTree/
├── packages/
│   ├── core/                   # 核心数据层：Zod Schema、原子 JSON 存储、树引擎、Markdown 导出、上下文重放
│   ├── adapters/
│   │   └── antigravity/        # Antigravity 适配器：ConversationService 客户端与生命周期同步钩子
│   ├── mcp-server/             # MCP 服务器：暴露 st_create_root / st_branch_subquestion / st_resolve_node 等工具
│   └── ui/                     # UI 宿主桥接抽象（面向 v0.2 Sidecar 常驻面板、MCP App 与独立 Web 查看器）
├── skills/                     # Skill 源文件（subq / back / tree）
├── plugins/
│   └── antigravity/            # 标准 Antigravity 插件包（plugin.json, mcp_config.json, hooks.json, rules, dist）
└── scripts/                    # esbuild 单文件打包与一键安装脚本
```

### MCP 工具清单

| 工具名 | 说明 |
| :--- | :--- |
| `st_create_root` | 初始化问题树并创建根问题节点（如 `[1]`），自动绑定当前会话并同步标题与分组 |
| `st_branch_subquestion` | 在父节点下创建子问题节点（如 `[1.1]`），继承工程创建独立子对话并返回 `conversation://` 跳转链接 |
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
- [ ] **v0.3+**：适配 Claude Code、Codex、Gemini CLI、Cursor 等更多 Agent，并提供通用本地 Web 问题树查看器。

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
