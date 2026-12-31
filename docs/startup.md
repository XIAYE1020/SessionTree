# SessionTree 启动与托盘设计

**Windows 版常驻系统托盘，直到用户主动退出。** 关闭浏览器只关闭页面，服务不会因空闲而停止。可以从托盘菜单开启登录时后台启动。安装和前台运行方式见 [README](../README.md#独立网页版)。

## 日常操作

![Windows 托盘右键菜单](tray-menu.png)

菜单使用 Windows 系统字体、选中颜色和勾选标记。「开机自启动」左侧出现勾号表示已开启。顶部灰色文字显示服务状态和实际地址。

| 操作 | 结果 |
| --- | --- |
| 双击桌面或开始菜单的 SessionTree | 启动托盘和本地网页服务，服务就绪后用默认浏览器打开问题树 |
| 再次双击快捷方式 | 已有托盘打开网页，同一个 Windows 登录会话内只运行一个托盘实例 |
| 双击托盘图标或右键选「打开问题树」 | 打开最近浏览的项目和节点，保留其他已打开页面的选择和草稿 |
| 右键选「复制网页地址」 | 复制当前服务实际使用的本机地址，方便在其他浏览器打开 |
| 打开「开机自启动」 | 当前用户下次登录 Windows 时只启动托盘和后台服务，不打开网页。开关默认为关 |
| 关闭「开机自启动」 | 取消下次登录时自动启动，当前服务继续运行 |
| 关闭所有网页 | 继续保留托盘和网页服务。未提交的草稿随对应标签页关闭而丢失 |
| 右键选「退出 SessionTree」 | 停止接受新的网页请求，等已接收的请求和后台任务结束，随后移除图标。MCP 和侧栏继续由各自的宿主管理 |
| 等待退出时再次双击快捷方式或托盘图标 | 等已有任务结束后启动一个新服务，打开一次网页。等待期间可选「取消重开并退出」 |

## 开机自启动

[托盘菜单](../scripts/windows/TrayMenu.cs) 每次打开时都检查当前用户启动文件夹中的 `SessionTree.lnk`。[启动快捷方式](../scripts/windows/StartupShortcut.cs) 使用与桌面快捷方式相同的可执行文件，额外传入 `--background`。即使托盘已在运行，带这个参数再次启动也不会通知它打开网页。

退出、更新和重新安装都保留已有选择。开关只管理指向当前程序且携带后台参数的快捷方式。若有同名的其他快捷方式，菜单会提示检查启动项，不覆盖或删除它。

## 项目和节点定位

首次打开时显示项目选择器。每次打开网页或项目选择器都会检查可用目录，并从共享登记表查找新增的问题树。即使托盘早于 Antigravity 启动，后来登记的树也能出现在列表里。前台的 `--isolated` 模式仍关闭自动发现。托盘程序的安装目录不会被当成研究项目。进入空目录时，点击「新建根问题」并提交后才创建树文件。

浏览位置按用户发起操作的时间排序。打开项目、选择节点或完成分叉后，网页向服务提交所选位置。自动恢复页面和后台轮询只读取位置。比如在 A 项目发起分叉后，又在另一页选择了 B 项目，即使 A 的分叉稍后才完成，下次从托盘打开的仍是 B。手动切回 A 时能看到分叉后的节点。

- 浏览位置保存在 `%LOCALAPPDATA%\SessionTree\views.json`，最多保留最近 50 个项目的路径、`treeId` 和 `nodeId`。排序时间只在服务运行期间使用。不会保存对话正文或草稿，也不修改项目的 `.session-tree/tree.json`。
- 服务重启后重新校验目录，分配本次运行的项目 ID。单条浏览记录无效时跳过该记录。上次的项目已移走或无法读取时，网页会请你重新选择。切换项目失败或中途取消时，原页面和草稿保留。树已替换或节点已删除时回到第一个根问题，避免跳到编号恰好相同的另一个节点。
- 打开网页不创建对话、不更改绑定。用户明确发起讨论时继续执行[分叉规则](agent-adapters.md#分叉规则)。跳转失败只重开已保存的对话，避免重复发送。

## 进程如何协作

[Windows 启动器](../scripts/windows/SessionTree.cs) 用 WinForms 的 `NotifyIcon` 提供托盘菜单。启动器按 Windows 用户和登录会话命名本地事件。重复启动时只给当前实例发出打开请求。没有周期性的网页存活检查。

1. 启动器读取安装时生成的 `node.path`。Windows 安装包使用随附的 Node.js，源码安装使用运行安装脚本的 Node.js。启动器在后台运行 `server.mjs --tray`，用独立管道连接子进程。
2. [网页入口](../packages/mcp-server/src/web/main.ts) 只监听 `127.0.0.1`。默认端口 3721 被占用或受限时，[监听逻辑](../packages/mcp-server/src/web/listener.ts) 让系统分配空闲端口，不访问或终止占用端口的程序。启动器从子进程的标准输出读取实际端口，拼出本机网址。
3. [网页服务](../packages/mcp-server/src/web/server.ts) 保留 Host、Origin、请求头和目录校验。[网页前端](../packages/ui/web/app.js) 按本次服务返回的项目 ID 打开项目。各端仍通过 [SessionTreeStore](../packages/core/src/store.ts) 读写同一份问题树。
4. 退出时启动器关闭子进程的标准输入。服务停止监听并自然结束，不强制终止 Node 进程。即使托盘进程意外退出，管道断开后网页服务也会停止监听。网页没有远程退出接口。

[Codex 适配器](../packages/adapters/codex/src/desktop.ts) 最多等 15 秒就会尝试跳转，此时首轮回答可能仍在生成。只要网页端启动的 Codex 子进程仍在工作，Node 就会继续等待，托盘显示「正在退出，等待任务完成」。这段时间不接收新的网页操作。

## 安装和更新

### Windows 一体化安装包（推荐）

从 [GitHub Releases](https://github.com/XIAYE1020/SessionTree/releases/latest) 下载 `SessionTree-Setup-x64.exe` 直接运行，无需管理员权限、无需提前退出旧托盘、也无需系统预先安装 Node.js：

1. 升级覆盖安装前，安装器会自动向正在运行的旧托盘发送 `Local\SessionTree.<SID>.Stop` 退出信号并等待其释放 `SessionTree.exe` 文件锁，同时清理可能残留的 `%LOCALAPPDATA%\SessionTree\web-runtime.json` 后台 `--daemon` 进程。
2. 安装界面会探测本机是否已安装 **Antigravity** 或 **Codex** 客户端并默认勾选对应插件配置项，在 `%LOCALAPPDATA%\SessionTree\app\node.exe` 与 `app\plugins` 落盘后自动完成插件写入与运行时绑定（系统 Node >= 20 优先，缺失时自动绑定内置私有 `node.exe`）。
3. 如果客户端的 MCP 仍在使用私有 Node，安装器会跳过内容相同的文件。需要替换时，先校验新文件，再把占用中的旧文件改名为 `node.exe.old.<时间戳>`。已有进程可以继续运行，新启动的进程使用新版。下次升级会清理已释放的旧文件。

### 跨平台 `npx` 启动与源码安装

- **macOS / Linux / 终端用户** 可按[安装指南](../README.md#下载与安装)使用 `npx` 运行 GitHub 发布的 CLI 包。全局安装后可使用 `session-tree setup`、`session-tree doctor` 和 `session-tree stop`。后台运行记录写入 `~/.session-tree/web-runtime.json`（Windows 为 `%LOCALAPPDATA%\SessionTree\web-runtime.json`），供 Antigravity 侧栏「网页导图」按钮与 CLI 复用。
- CLI 启动后台前会将网页和插件模板复制到运行记录旁的 `app/`。与已安装的 Windows 托盘并用时，指定端口的独立后台使用 `app/npx/`。清理 npm 临时缓存不会影响运行中的服务。运行新版 CLI 时会检查服务版本，等待旧版后台处理完请求后在原端口重启。同版或新版后台可直接复用，托盘请用安装器升级。
- 运行记录包含服务类型、版本、进程号、启动时间和实际端口。临时前台服务不会覆盖常驻服务的记录。托盘和后台会定期检查并恢复丢失的记录，退出时只清理自己的记录。
- **从源码安装**时，[构建脚本](../scripts/build-plugin.mjs) 在 Windows 上编译 `dist/web/SessionTree.exe`，图标沿用网页的树形标志。两种安装方式都用[安装脚本](../scripts/install-windows-tray.mjs) 将程序、网页资源和 `plugins/` 复制到 `%LOCALAPPDATA%\SessionTree\app` 并校验文件，在桌面和开始菜单创建快捷方式。更新源码后退出托盘，再运行 `pnpm run build` 和 `pnpm run install:tray`。如果系统 Node.js 移动了位置，重新运行 `pnpm run install:tray` 或在网页右上角「客户端体检」点一键修复即可。

- 直接运行 `SessionTree.exe --background` 只启动托盘和服务。已有实例在退出时，这个参数不会安排重开。`SessionTree.exe --exit` 与托盘退出菜单使用同一条退出流程，启动中也能接收退出请求。再次发出退出请求可取消已安排的重开。
- `pnpm run web` 仍独立前台运行，用 `Ctrl+C` 停止。托盘不会接管前台实例，也不会合并 `--isolated` 项目。若前台服务的端口已被托盘使用，可指定 `--port=3722`。
- 旧网页在服务退出后会显示同步失败。重启后请从托盘重新打开。若之前的发送结果不确定，先检查树上是否已经出现新节点，避免重复发送。

## 网页直达入口

Antigravity 侧栏顶栏的「🌐 网页导图」按钮会通过 `web-runtime.json` 发现或静默拉起本地托盘 / 网页服务，先由本机启动器登记工作区，再打开 `http://127.0.0.1:<port>/?openWorkspace=...&treeId=...&nodeId=...` 定位到当前项目与节点。网页只会自动切换到已登记的项目。链接中的陌生路径会填入「打开或新建课题」，需要手动确认才能添加。普通聊天、Hook 触发、查看文字树和原生 Fork 通知都不会自动弹出网页。
