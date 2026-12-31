SessionTree | 简体中文 / English
https://github.com/XIAYE1020/SessionTree

先安装 Node.js 20 或以上版本，完整解压到固定目录。无需 pnpm。
按需安装一个或两个插件。请先安装对应的客户端。

  Windows      双击 Install-Codex.cmd 或 Install-Antigravity.cmd。
  其他平台     在解压目录打开终端，运行下面对应的命令。

  Codex        node scripts/install-codex-plugin.mjs
  Antigravity  node scripts/install-antigravity-plugin.mjs --no-workspace

Codex 需要支持插件的 CLI。安装后打开新对话，输入 $session-tree:tree。
请保留解压目录作为 Codex 本地插件源。升级时解压到原目录，重新运行安装。
如果此前已从源码安装，请更新原插件源，避免重复注册。
Antigravity 安装后打开 SessionTree 侧栏，输入 /tree。若未显示，请重启客户端。

独立网页可在终端中运行下方命令。把路径改为项目的绝对路径，按 Ctrl+C 停止。
  node dist/web/server.mjs --workspace="/path/to/project"
  http://127.0.0.1:3721/
Windows x64 用户推荐直接下载 SessionTree-Setup-x64.exe 一体化安装托盘、网页与双端插件（自带私有 Node.js，升级时自动退出旧托盘）。
macOS / Linux 或已有 Node.js 20+ 的终端用户也可通过 GitHub 发布包直接启动。在命令末尾加上 setup 即可配置插件。
  npx https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz

English
Install Node.js 20 or newer and extract the entire archive to a permanent folder.
No pnpm or build step is required. Install the host app for each plugin you want.

  Windows      Double-click Install-Codex.cmd or Install-Antigravity.cmd.
  Other OS     Open a terminal in the extracted folder and run the relevant command.

  Codex        node scripts/install-codex-plugin.mjs
  Antigravity  node scripts/install-antigravity-plugin.mjs --no-workspace

Codex requires a CLI with plugin support. Open a new chat and enter $session-tree:tree.
Keep this folder as the local marketplace. To update, extract here and rerun the installer.
If you installed from source, update the original checkout to avoid a duplicate marketplace.
In Antigravity open the SessionTree panel and try /tree. Restart the host if needed.

To run the local web app, substitute an absolute project path. Stop with Ctrl+C.
  node dist/web/server.mjs --workspace="/path/to/project"
  http://127.0.0.1:3721/
On Windows x64, SessionTree-Setup-x64.exe installs the tray, web app, private Node.js, and optional agent plugins in one step (automatically stopping any older tray on upgrade).
With Node.js 20+ you can also run the GitHub release directly. Append setup to configure plugins.
  npx https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz
https://github.com/XIAYE1020/SessionTree/blob/main/README.en.md
