# 🌳 SessionTree

**简体中文** · [English](./README.en.md)

**把科研讨论整理成一棵问题树。** 在网页或 Antigravity 侧栏选中父问题，输入子问题，选择 Codex 或 Antigravity，SessionTree 就会创建并打开子对话。讨论结束后，用 `/back` 或 `$session-tree:back` 把结论写回父问题。

## 下载与安装

[最新版本](https://github.com/XIAYE1020/SessionTree/releases/latest) · [更新记录](./CHANGELOG.md) · [SHA-256 校验值](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SHA256SUMS.txt)

| 平台与方式 | 下载 / 命令 | 说明 |
| --- | --- | --- |
| Windows x64 一体化安装包（推荐） | [SessionTree-Setup-x64.exe](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SessionTree-Setup-x64.exe) | 双击安装到当前用户，无需管理员权限或系统 Node.js。同时安装托盘、独立网页并可选自动配置 Antigravity / Codex 插件；升级时自动停止旧托盘 |
| macOS / Linux / 终端一键启动 | [session-tree-2.0.0.tgz](https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz) | 需 Node.js 20+。复制下方命令即可直接启动，无需手动解压 |
| 离线插件包（含桌面安装脚本） | [SessionTree-Plugins.zip](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SessionTree-Plugins.zip) | 完整解压，Windows 下双击 `Install-Codex.cmd` / `Install-Antigravity.cmd` 或按下方命令安装 |

Windows 安装器尚未进行代码签名。可以在下载目录用 PowerShell 运行 `Get-FileHash .\SessionTree-Setup-x64.exe`，与同版本的 `SHA256SUMS.txt` 核对。

**第一次打开网页不知道怎么开始？** 安装后首次打开会自动展示交互式「示例课题树」与三步上手引导，无需先配客户端或输入文件夹路径：
- 点击 **「选择本地文件夹」** 直接弹出系统原生文件夹选择框（Windows / macOS / Linux），一步打开项目；
- 或点击 **「在默认科研笔记空间新建课题」**，只需输入课题名称即可在应用目录下开聊（Windows 位于 `%LOCALAPPDATA%\SessionTree\notebooks`，macOS / Linux 位于 `~/.session-tree/notebooks`）；
- 点击顶栏 **「客户端体检」** 胶囊随时检测本机 Antigravity 与 Codex 状态并一键安装或修复（在 Windows 一体化安装包环境下无系统 Node.js 也会自动绑定内置私有 `node.exe`）。

**跨平台启动**（需 Node.js 20+）

npm 注册表里的同名包属于其他项目。请用下面的 GitHub 发布地址直接启动，也可以下载、核验后在下载目录运行 `npx ./session-tree-2.0.0.tgz`。

```bash
npx https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz
```

如果经常使用，可以安装到全局，之后直接运行 `session-tree`。

```bash
npm install --global https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz
session-tree

# 指定端口或工作区启动（可用 --no-open 仅启动后台服务）
session-tree --port=3721 --workspace="/path/to/project"

# 一键检测并安装/修复本机 Antigravity 与 Codex 插件（支持 antigravity / codex / --all）
session-tree setup

# 检查 Node 运行时、Antigravity 在线连接与 Codex 登录/插件状态
session-tree doctor

# 停止后台网页服务
session-tree stop
```

如果使用离线包 [SessionTree-Plugins.zip](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SessionTree-Plugins.zip)，可在解压目录按需运行：

```bash
# Codex 桌面端和 CLI 共用一个插件
node scripts/install-codex-plugin.mjs

# Antigravity
node scripts/install-antigravity-plugin.mjs --no-workspace

# 也可以前台运行网页（Ctrl+C 停止）
node dist/web/server.mjs --workspace="/path/to/project"
```

**升级时**，Windows 用户直接运行新版 `SessionTree-Setup-x64.exe`，安装器会关闭旧托盘、清理残留后台并替换文件。终端用户从[最新版本](https://github.com/XIAYE1020/SessionTree/releases/latest)复制新版 CLI 地址，重新运行上面的启动或安装命令。新版 CLI 启动时会在原端口更新旧版后台。需要更新插件时，在启动命令末尾加上 `setup`。离线 ZIP 用户请解压到原目录后重新运行安装脚本。已有 `schemaVersion: 1` 问题树无需手工迁移。

## 问题树如何共享

比如讨论实验不稳定的原因时，可以把「换随机种子会怎样？」分叉到一个子对话里。实验过程留在子对话里，回到父问题时只带回结论和产物路径。

每个问题节点最多只有一个当前对话，旧对话保留在历史中。只要打开同一个项目目录，两端就能读写 `.session-tree/tree.json` 中的问题、背景、笔记和结论。每次更新都会生成一份可浏览的 `.session-tree/TREE.md`。

---

## ✨ 核心特性（v2.0.0）

- **零门槛冷启动与一体化安装**：Windows `SessionTree-Setup-x64.exe` 整合托盘、网页、私有 Node.js 与双端插件一键安装（升级自动优雅退出旧托盘）；macOS / Linux 支持 `npx` 一键拉起网页与安装插件；首次打开提供交互式示例课题树、系统原生文件夹选择器与免目录默认科研笔记空间。
- **客户端可视化体检中心**：网页顶栏实时探测本机 Node.js、Antigravity 在线状态与 Codex CLI / 登录 / 插件源完整性，支持一键安装、迁移持久插件源、热刷新及无系统 Node.js 时自动绑定内置 `node.exe`。
- **去命令化日常交互与大屏直达**：在网页或侧栏将节点切为「已解决 / 已搁置」时自动展开内联结题卡并零 Token 预提炼结论草稿；Antigravity 侧栏顶栏点击「网页导图」即可直达大屏思维导图并精准定位当前节点；双端 Skill 与规则全面增强自然语言口语触发（完全兼容 `/subq`、`/back`、`/tree` 与 `$session-tree:*`）。
- **独立网页版**可以切换项目，用列表或导图浏览问题树。从任意节点分叉，选择 Agent，自动发送子问题并打开新对话。
- **同一 Agent 用原生 Fork**。网页、侧栏和两个客户端的分叉命令都从父节点当前对话继承历史，只发送新问题。跨 Agent 时压缩当前讨论，再新建对话。
- **Antigravity 侧栏**和网页版共用列表、导图和问题详情。侧栏用左侧竖线标明宿主当前对话，选中的问题有独立底色。还可以绑定当前对话、将已有对话挂为子问题，或预览关联文件。
- Antigravity 内还可以用 `/subq <子问题>`、右侧 **SessionTree 面板**或原生 **Fork** 按钮分叉。
- **已删除对话自动巡检与续接**。侧栏和 `/tree` 会检查关联的 Antigravity 对话。删除对话后，侧栏标注「对话已删除」，保留节点、背景和结论。选中问题，点「用 Antigravity 新建对话」或「用 Codex 新建对话」即可继续讨论。
- **Antigravity 项目与分组**。新子对话通过本地 `ConversationService` 继承父对话的 `projectId`、`environmentId` 和 `conversationGroupId`。标题加上 `[1.1]`、`✅ [1.1]` 等前缀。
- **结论同步**。Antigravity 的 `SessionStart` 和 `PreInvocation` Hook 会在切回父对话时带入最新的子问题结论。
- **可用 Git 管理的笔记**。每次更新都会重新生成 `.session-tree/TREE.md`，包含树形导航和每个节点的详细记录。
- **Codex 桌面端与 CLI** 共用本地插件。桌面端可以打开已有对话或预填续接消息，CLI 可以从项目目录运行续接命令。

---

## 独立网页版

### Windows 系统托盘

双击桌面或开始菜单的 **SessionTree**。首次打开选择项目，以后恢复最近浏览的项目和节点。重复启动会打开网页，并复用已有的托盘和后台服务。

- **关闭所有网页后，服务仍然运行。** 双击通知区域的绿色树形图标重新打开。图标可能在任务栏的折叠菜单中。
- 右键托盘图标，勾选 **「开机自启动」**，下次登录 Windows 时只启动托盘和本地服务，不会自动打开网页。默认关闭，再次点击即可取消勾选。手动双击快捷方式仍会打开网页。
- 菜单顶部显示服务状态和实际地址。默认使用 `127.0.0.1:3721`，端口占用时自动换用空闲端口。点击「复制网页地址」即可在其他浏览器打开。
- 「退出 SessionTree」会等待正在处理的请求和 Codex 首轮任务完成。退出不影响开机自启动设置。未提交的草稿仅保存在当前标签页。

升级时直接运行新版 `SessionTree-Setup-x64.exe`，安装器会自动关闭旧托盘。更多细节见[启动与托盘设计](docs/startup.md)。

### 使用网页

1. 点顶部项目名选择项目。网页版还可以输入本机文件夹的绝对路径。两端点「新建根问题」默认都只创建问题节点。侧栏有未绑定的对话时，可主动勾选「绑定当前对话」。
2. 网页和侧栏的列表、导图操作相同。单击节点查看详情，点节点右侧的「打开」或双击节点，进入它的当前对话。按 `/` 可以搜索问题或笔记。
3. 点父节点右侧的「分叉子问题」才会展开输入框。输入子问题，选择 **Codex** 或 **Antigravity**，默认沿用父节点当前对话的 Agent。按 `Esc`、点收起按钮或选中其他节点即可收起输入框。在同一页面再次点该节点的分叉按钮，会恢复草稿、目标 Agent 和「仅用节点资料」选项。若另一端更换了父节点的当前对话，核对后重新选择 Agent 才能发送。
4. 点「创建并打开」或按 `Enter`，用 `Shift+Enter` 换行。创建后会选中新节点。若客户端没有切到前台，点「打开当前对话」即可重试，不会再发一次问题。
5. 详情顶部可以复制续接上下文、编辑问题、删除问题或收起详情。编辑窗口里可以一起修改标题、完整问题、状态、结论并追加笔记，点「保存更改」后写入。删除问题和让其他 Agent 接手都需要确认。

| 目标 | 如何准备 | 发出子问题后 |
| --- | --- | --- |
| Codex 桌面端 | 安装桌面端和支持 `app-server` 的 Codex CLI，确认已登录。插件提供树命令和回写能力 | 网页在所选项目中分叉或新建线程，发送子问题，等首轮完成后用 `codex://threads/…` 打开。最多等 15 秒，较长的回复会继续生成。首轮不会代你批准操作，需要授权的步骤请在桌面端继续 |
| Antigravity | 安装插件，启动客户端并打开 **SessionTree** 侧栏。建议先在 Antigravity 打开对应项目 | 插件创建并发送新对话，侧栏负责切换。面板关闭时，跳转请求会保留 45 秒。已有父对话或项目映射时沿用其项目归属 |

网页列表、思维导图和 Antigravity 侧栏使用相同的状态图标。蓝色圆点表示进行中，绿色对勾表示已解决，琥珀色暂停符号表示已搁置。节点上的 ChatGPT 图标代表当前 Codex 对话，彩色 Antigravity 图标代表当前 Antigravity 对话。只有历史对话的节点不显示归属图标。网页跟随系统主题，侧栏优先跟随宿主主题。

网页会把启动目录和手动添加的项目登记到 Antigravity 的 SessionTree 侧栏。项目列表里的「未建树」表示该目录还没有问题树。切换到已绑定的 Antigravity 对话，侧栏会按问题树里的绑定定位节点，即使客户端报告的工作区是 `scratch`。手动查看其他项目不会更改绑定，切换对话后会恢复自动定位。

前台运行时，网页默认显示启动目录和 Antigravity 中已登记且有问题树的项目。可以重复指定 `--workspace`，用 `--isolated` 关闭自动发现，用 `--port` 更换端口。例如在 Windows 下运行

```powershell
node dist/web/server.mjs --workspace="D:\Projects\Research" --isolated --port=3722
```

服务仅监听 `127.0.0.1`。请只打开可信的项目。网页直接读写项目中的 `.session-tree`，浏览和编辑不向 Agent 发消息。

**分叉只看所选父节点的当前对话。** 假设节点 1 以前用 Codex，现在用 Antigravity。选 Antigravity 会从当前对话原生 Fork，只发送新问题。选 Codex 会从当前 Antigravity 对话提取摘要，在 Codex 中新建子对话。以前的 Codex 记录留在历史中。父节点没有当前对话时，直接用节点资料新建。原生 Fork 失败时保留草稿，不自动改发摘要。

**让其他 Agent 接手同一问题。** 例如，当前对话在 Antigravity，点「打开当前对话」会回到原对话。点「用 Codex 接手」并「确认接手」后，Codex 会新建对话，原对话进入历史。节点编号、子树、状态和结论保持不变，后续分叉以新对话为准。在历史对话里点「查看」只会打开记录，点「设为当前对话」才会更改分叉来源。

**跨 Agent 会传什么？** 工具在本机从当前对话的近期用户需求和回答中抽取最多四段文字，可能包含原句，再结合该节点的问题、背景、结论、笔记和文件路径。不会自动附带同级问题或读取关联文件正文。对话命令也可以直接提供提炼过的摘要。无法读取时可以重试，或明确选择“仅用节点资料”。

**升级旧项目** 无需手工迁移。若有多条活跃绑定，按绑定时间选最新一条，时间相同取列表中靠后的记录。旧的删除标记保留。读取不改文件，下一次正常保存时才写入历史状态。升级后请刷新网页服务和两个插件，避免旧版本读取到不认识的历史状态。

## Codex 桌面端和 CLI

在 Windows 上，Antigravity 侧栏和网页可以直接使用 Microsoft Store 版 Codex 自带的 CLI。即使普通终端里找不到 `codex`，也无需为侧栏另外安装一份。自定义安装目录可通过 `SESSION_TREE_CODEX_PATH` 指定 `codex.exe` 的绝对路径，设置后重启对应宿主。

桌面端和 CLI 使用同一个 `CODEX_HOME` 时只需装一次。安装脚本会把 `plugins/` 注册为本地插件源 `session-tree-local`，安装并校验 `session-tree`。安装后请新开一个 Codex 对话或重启 CLI。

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
- **方式 B（右侧 SessionTree 面板直接分叉）**。点击任意父节点右侧的 **「分叉子问题」** 图标展开输入框。输入问题，按 **Enter** 或点击 **「创建并打开」** 即可进入新对话。用 **Shift+Enter** 换行。
  - 无需先切回父对话。面板从完整问题生成短标题，默认使用父节点当前 Agent，也可以选择另一个 Agent。
  - 若当前对话还未绑定，仍可用 **「将当前对话挂为子问题」** 把它加入树中。
- **方式 C（原生界面 Fork 自动同步）**：直接点击 Antigravity 聊天界面原生的 **Fork** 按钮分叉对话并提出新子问题，Agent 会自动检测 `<fork_notice>` ，只在来源是节点当前对话时登记一次。

### 3. 子问题讨论完毕：沉淀结论并返回父问题 `/back`
在子对话中推导出结论后输入：
```text
/back
```
（若决定暂不深究，可输入 `/back 暂缓，待二维基准实验完成后再评估` 将节点标为 `🟡 已搁置`。）

Agent 会把结论和脚本、笔记的路径写回 `.session-tree/tree.json` 与 `.session-tree/TREE.md`。问题解决后，子对话标题会加上 `✅ [1.1]` 前缀。点击返回链接切回父对话，直接说「基于 1.1 的结论，我们继续分析边界层」。启用 Hook 后，父对话会自动收到 `[1.1]` 的最新结论。

### 4. 查看全局问题树与其它常用命令 `/tree`
- `/tree`：在对话中输出带状态颜色图标（🟢 已解决 / 🔵 进行中 / 🟡 已搁置）、`👈 当前会话` 标记与可点击 `conversation://` 链接的问题树；
- `/tree attach 1.2`：将当前已有对话手动绑定到节点 `[1.2]`；
- `/tree resume 1.3`：在全新对话（或其他不支持跳回原会话的 Agent）中通过**上下文重放**恢复节点 `[1.3]` 的完整脉络并续接讨论；
- `/tree note <阶段性发现>`：不结束当前节点，随手往当前节点档案里追加一条过程笔记。

- **「复制续接上下文」**。在网页或侧栏选中一个节点，复制问题脉络、背景、笔记、子问题结论与关联文件，再粘贴到新对话中继续讨论。

---

## 从源码构建

使用[发布包](#下载与安装)时可以跳过这一节。开发需要 Node.js 20+ 和 pnpm 9+。Windows 构建使用系统自带的 .NET Framework C# 编译器。在仓库根目录执行

```bash
pnpm install
pnpm test
pnpm run typecheck
pnpm run build
```

按需运行以下命令。

| 命令 | 用途 |
| --- | --- |
| `pnpm run web` | 在前台运行网页。默认地址为 [127.0.0.1:3721](http://127.0.0.1:3721/)，按 `Ctrl+C` 停止 |
| `pnpm run install:tray` | 从源码安装到当前 Windows 用户，创建桌面和开始菜单快捷方式。手动更新流程见[源码安装](docs/startup.md) |
| `pnpm run install:codex` | 安装本地插件。需要支持 `codex plugin marketplace add` 和 `codex plugin add` 的 CLI |
| `pnpm run install:agy` | 复制插件到 `~/.gemini/config/plugins/session-tree` 并尝试刷新正在运行的服务 |
| `pnpm run package:release` | 在 Windows x64 上生成安装器、插件 ZIP、CLI 压缩包和校验文件到 `dist/release/`。需要 npm、官方签名的 x64 Node.js，并联网获取校验值和许可证 |

也可以将构建后的 `plugins/antigravity` 手动复制为 `%USERPROFILE%\.gemini\config\plugins\session-tree`，在 Antigravity 中通过 `customization://session-tree` 查看状态。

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
- [x] **[v1.0.0](CHANGELOG.md#100---2026-12-30)** 支持 Codex 桌面端和 CLI，独立网页与 Antigravity 侧栏共用列表和导图。可从任意节点分叉到 Codex 或 Antigravity，Windows 托盘支持后台启动和恢复浏览位置。
- [x] **[v2.0.0](CHANGELOG.md#200---2026-12-31)** 零门槛体验升级：Windows 一体化安装升级器、跨平台 `npx` CLI、原生文件夹选择与默认笔记空间、可视化客户端体检中心、内联结题预提炼与侧栏大屏直达。
- [ ] 适配 Claude Code、Gemini CLI、Cursor 等更多 Agent。

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
