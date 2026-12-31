# 🌳 SessionTree

[简体中文](./README.md) · **English**

**Organize research conversations as a tree of questions.** Pick a parent question in the web app or Antigravity panel, enter a follow-up, and choose Codex or Antigravity. SessionTree creates and opens the child conversation. When you finish, use `/back` or `$session-tree:back` to bring the conclusion back to the parent.

## Download and install

[Latest release](https://github.com/XIAYE1020/SessionTree/releases/latest) · [Changelog](./CHANGELOG.md) · [SHA-256 checksums](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SHA256SUMS.txt)

| Option | Download / Command | How to install |
| --- | --- | --- |
| Windows x64 unified setup (Recommended) | [SessionTree-Setup-x64.exe](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SessionTree-Setup-x64.exe) | Run for your Windows account—no admin access or system Node.js required. Installs the tray, web app, private Node.js, and optional Antigravity / Codex plugins; upgrades stop the old tray automatically. |
| macOS / Linux / terminal CLI | [session-tree-2.0.0.tgz](https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz) | Requires Node.js 20+. Use the command below to launch without extracting the archive. |
| Offline plugin archive | [SessionTree-Plugins.zip](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SessionTree-Plugins.zip) | Extract the entire archive. On Windows, double-click `Install-Codex.cmd` or `Install-Antigravity.cmd`, or run the commands below. |

The Windows installer is unsigned. Run `Get-FileHash .\SessionTree-Setup-x64.exe` in PowerShell from the download folder and compare the result with `SHA256SUMS.txt` from the same release.

**First time opening the web app?** Launch straight into an interactive **Demo Tree** with a 3-step onboarding bar—no client setup or path pasting required first:
- Click **选择本地文件夹** (Choose local folder) to open the native OS folder dialog (Windows / macOS / Linux);
- Or create a **Default Research Notebook** directly from a topic title (`%LOCALAPPDATA%\SessionTree\notebooks` on Windows, `~/.session-tree/notebooks` on macOS / Linux);
- Click **客户端体检** (Client Doctor) in the top bar anytime to inspect Antigravity and Codex status and install or repair plugins in one click (automatically binding the bundled `node.exe` on Windows when system Node.js 20+ is absent).

**Cross-platform launch** (Node.js 20+)

The same name on the npm registry belongs to a different project. Run the GitHub release directly, or download and verify the archive and run `npx ./session-tree-2.0.0.tgz` in the download directory.

```bash
npx https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz
```

For regular use, install the CLI globally and use the shorter `session-tree` command.

```bash
npm install --global https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz
session-tree

# Target a custom port or workspace (use --no-open to skip opening a browser)
session-tree --port=3721 --workspace="/path/to/project"

# Auto-detect and configure Antigravity / Codex plugins (or pass antigravity / codex / --all)
session-tree setup

# Check Node runtime, live Antigravity status, and Codex CLI/auth/plugin health
session-tree doctor

# Stop the background local web server
session-tree stop
```

If using the offline archive [SessionTree-Plugins.zip](https://github.com/XIAYE1020/SessionTree/releases/latest/download/SessionTree-Plugins.zip), run from the extracted folder:

```bash
# One plugin for Codex desktop and CLI
node scripts/install-codex-plugin.mjs

# Antigravity
node scripts/install-antigravity-plugin.mjs --no-workspace

# Optional foreground web server (Ctrl+C to stop)
node dist/web/server.mjs --workspace="/path/to/project"
```

**Updating** — On Windows, run the new `SessionTree-Setup-x64.exe` to stop the old tray and any remaining background daemon before updating. For the CLI, repeat the launch or install command with the tarball URL from the [latest release](https://github.com/XIAYE1020/SessionTree/releases/latest). Starting the updated CLI upgrades an older daemon on its existing port. Append `setup` to the launch command to refresh plugins. Offline ZIP users should extract over the same folder and rerun the installer script. Existing `schemaVersion: 1` trees need no manual migration.

## How the tree is shared

Suppose you're investigating an unstable experiment. Branch “What happens with a different random seed?” into its own conversation. Keep the details there, then return to the parent with the conclusion and links to your results.

Each node has at most one current conversation. Previous conversations remain in its history. Open the same project folder in each client to share the questions, context, notes, and conclusions in `.session-tree/tree.json`. Every update regenerates the browsable `.session-tree/TREE.md`.

## Features in v2.0.0

- **Zero-friction onboarding & unified setup.** `SessionTree-Setup-x64.exe` installs the tray, web app, private Node.js runtime, and optional Antigravity/Codex plugins in one step (auto-stopping the previous tray on upgrade). `npx` brings the same one-command web launch and plugin setup to macOS and Linux. First-time web launches show an interactive Demo Tree, native OS folder picker, and directory-free Research Notebooks.
- **Visual Client Doctor.** Inspect live Antigravity status, Codex CLI/login/marketplace health, and Node.js bindings in the web app (`客户端体检`), with one-click installation, persistent marketplace migration, and automatic bundled `node.exe` binding on Windows.
- **Commandless workflow & panel-to-web deep link.** Marking a node resolved or parked opens an inline conclusion card with zero-token draft extraction and cross-agent title prefix sync (`✅` / `⏸️`). Click **网页导图** in the Antigravity panel to open and focus the node in the full web mind map. Both hosts also respond to natural-language triggers alongside `/subq`, `/back`, `/tree`, and `$session-tree:*`.
- **Standalone web app.** Switch projects, browse a list or mind map, and branch from any node. SessionTree sends the new question and requests a switch to the new conversation.
- **Native forks.** The web app, panel, and chat commands use the selected parent's current conversation. With the same agent, the child inherits its history and receives just the new question. Switching agents creates a conversation from a summary.
- **Antigravity panel.** A vertical bar marks the host's current conversation. A separate highlight marks your selection. You can bind an existing chat, attach it as a child, or preview a linked file.
- **Missing conversations.** The panel and `/tree` detect deleted Antigravity conversations. Their nodes retain context and conclusions. Select one and start a new conversation with either agent.
- **Project grouping.** Antigravity's local `ConversationService` carries over the parent's `projectId`, `environmentId`, and `conversationGroupId`. Titles include prefixes such as `[1.1]` and `✅ [1.1]`.
- **Conclusion sync.** Antigravity's `SessionStart` and `PreInvocation` hooks bring new child conclusions into the current parent chat when you return.
- **Markdown export.** `.session-tree/TREE.md` includes navigation and a detailed record for each node. You can track it in Git.
- **Codex desktop and CLI.** Both use the same local plugin. Open a saved desktop thread or run the resume command from a terminal.

## Standalone web app

### Windows tray

Open **SessionTree** from the desktop or Start menu. Choose a project the first time. Subsequent launches restore the last project and node and reuse the running tray and web service.

- Double-click the green tree in the notification area to reopen the web app. Windows may place the icon in the overflow menu.
- Right-click and check **开机自启动** (Launch at sign-in) to start the tray and service silently at your next sign-in. Clicking the shortcut still opens a browser. Uncheck the menu item to turn this off.
- The top of the menu shows the actual address. The tray tries `127.0.0.1:3721` and falls back to an available port. Choose **复制网页地址** (Copy address) to use a different browser.
- **退出 SessionTree** (Quit) waits for active requests and first Codex turns to finish. It preserves your sign-in preference. Unsent drafts live only in their browser tab.

Run the new `SessionTree-Setup-x64.exe` to update. Setup closes the previous tray automatically. See [startup and tray behavior](docs/startup.md) for implementation details in Chinese.

### Using the web app

The interface currently uses Chinese labels. This guide includes the labels for common actions.

1. Click the project name at the top or enter a local folder's absolute path. **新建根问题** creates a node by default. If the panel has an unbound conversation, you can check **绑定当前对话** to attach it.
2. In the list or map, click a node for details. Double-click or choose **打开** to open its current conversation. Press `/` to search questions or notes.
3. Click **分叉子问题** on a parent. Enter the question and select **Codex** or **Antigravity**. The default is the parent's current agent. Press `Esc` or select another node to collapse the form. Reopening it in the same tab restores the draft, agent, and **仅用节点资料** (Use node data only) preference. If another client has switched the parent's conversation, review it and select an agent again.
4. Click **创建并打开** or press `Enter`. Use `Shift+Enter` for a line break. SessionTree selects the new node. If the client stays in the background, **打开当前对话** retries navigation without sending the question again.
5. In the details panel, copy context, edit, delete, or collapse. Edit the title, question, status, conclusion, and notes together, then click **保存更改**. Deleting a node or handing it to a different agent requires confirmation.

| Target | Preparation | What happens after you send |
| --- | --- | --- |
| Codex desktop | Install and sign in to the desktop app and a CLI with `app-server` support. The plugin supplies the tree commands. | SessionTree forks or creates a thread in the selected project, sends the question, and opens `codex://threads/…` after the first turn or 15 seconds. Longer replies continue in the background. Review any actions requiring approval in Codex. |
| Antigravity | Install the plugin, launch the client, and open the **SessionTree** panel. Open the corresponding project first if possible. | The plugin creates and sends the conversation. The panel handles navigation. If closed, it has 45 seconds to pick up the request. SessionTree reuses the parent conversation's project or an existing project mapping when available. |

A blue dot means active, a green check means resolved, and an amber pause means parked. The ChatGPT and Antigravity icons identify the agent for the current conversation. A node with only historical conversations has no agent icon. The web app follows your system theme. The panel prefers the host theme.

The web app registers its starting directory and manually added projects with the panel. **未建树** indicates a folder with no tree yet. The panel follows bindings even if Antigravity reports `scratch`. Manually browsing a different project leaves those bindings intact. Switching conversations resumes automatic navigation.

The foreground server discovers the launch folder and registered Antigravity projects with trees. Repeat `--workspace` to include multiple folders, use `--isolated` to disable discovery, and use `--port` to change the port.

```powershell
node dist/web/server.mjs --workspace="D:\Projects\Research" --isolated --port=3722
```

The server listens only on `127.0.0.1`. Open trusted projects only. Browsing and editing read and write the project's `.session-tree` locally. Those actions send no messages to an agent.

### Branching, handoff, and history

**Only the selected parent's current conversation is a fork source.** Say node 1 used to belong to Codex and now uses Antigravity. Choosing Antigravity uses a native fork. Choosing Codex starts a new chat with a summary of the current Antigravity discussion. The older Codex thread remains in history. A parent with no current conversation uses node data alone. If a native fork fails, your draft stays available and no summary is sent automatically.

**Handing off the same question.** Select **用 Codex 接手** and confirm to move the same question to a new Codex conversation. Its previous conversation moves to history. The node number, children, status, and conclusion stay intact. In history, **查看** only opens a record. **设为当前对话** explicitly makes it the source for future branches.

**What crosses agents?** SessionTree extracts up to four passages from recent user requests and answers locally. They may include verbatim text. It includes the question, context, conclusion, notes, and file paths. Sibling questions and linked file contents are excluded. Chat commands can supply a prepared summary. If extraction fails, retry or explicitly select node data only.

**Older projects.** For multiple active bindings, the most recent binding wins. Ties favor the later list entry. Deletion markers survive. Reading leaves the file untouched until the next normal save. Update the web app and both plugins together so all clients recognize historical bindings.

## Codex desktop and CLI

On Windows the installer, panel, and web app can use the CLI bundled with the Microsoft Store version of Codex. For a custom path, set `SESSION_TREE_CODEX_PATH` to the absolute path to `codex.exe` and restart the host.

Install once if desktop and CLI share the same `CODEX_HOME`. The installer registers `plugins/` as the local marketplace `session-tree-local`, installs `session-tree`, and verifies the files. Open a new desktop chat or restart the CLI.

For automatic sync, review the `SessionStart` and `UserPromptSubmit` hooks in desktop settings or via `/hooks` in the CLI. The installer leaves that trust decision to you. Skills and MCP tools can also be used manually. See the [Codex hooks guide](https://learn.chatgpt.com/docs/hooks).

| Enter in a Codex conversation | Result |
| --- | --- |
| `$session-tree:tree init Why is this experiment unstable?` | Create a root question and bind this thread. |
| `$session-tree:subq Branch from 1. What changes with a different seed?` | Create a child and get a desktop link and CLI command. |
| `$session-tree:back` or `$session-tree:back Park this until the data arrives` | Save a conclusion or reason for pausing and return to the parent. |
| `$session-tree:tree` | Show the tree, current node, and child progress. |
| `$session-tree:tree resume 1.1` | Load the node's context, notes, and conclusions in a new chat. |
| `$session-tree:tree attach 1.1` | Attach an existing conversation to a node. |
| `$session-tree:tree note Record the experimental settings` | Append a note to the current node. |

The web app and chat commands both use the local Codex App Server to create a thread, send the message, and save the binding before opening it. To continue in the CLI, run the returned `codex resume <thread-id>` command. Use `$session-tree:tree resume <node>` for an unbound node in an older project.

Both clients share the project files. Only the parent's current conversation receives automatic updates. Viewing history leaves unread child conclusions available to the current conversation.

## Antigravity workflow

### 1. Start a main question

In a project conversation, enter

```text
/tree init How does sparse attention affect convergence in long-sequence PDE solvers?
```

You can also start with `/subq` midway through a conversation. SessionTree registers the main discussion as root `[1]` and branches to `[1.1]`.

### 2. Branch a follow-up

- **Chat.** Try `/subq Can low-rank truncation errors grow exponentially after T autoregressive steps?` A native fork receives the question and returns a link.
- **Panel.** Click **分叉子问题** on any parent, enter a question, pick an agent, and press `Enter`. The panel generates a short title from the full question. You can also use **将当前对话挂为子问题** to add an existing unbound chat.
- **Native Fork button.** Fork in Antigravity and ask the follow-up. SessionTree handles the `<fork_notice>` once if its source is the current conversation of a node. Historical sources are skipped.

### 3. Save a conclusion and return

Enter `/back` in the child chat. To pause, try `/back Park this until we finish the 2D benchmark`.

The agent records a structured conclusion and paths to scripts or notes, updates the child title to `✅ [1.1] …` for a resolved question, and provides a link to the parent. Follow it and ask to continue with the new result. With hooks enabled, the parent receives the latest conclusion.

### 4. Navigate the tree

- `/tree` shows statuses, a current-conversation marker, and clickable `conversation://` links.
- `/tree attach 1.2` binds the current conversation to node `[1.2]`.
- `/tree resume 1.3` reconstructs the context of node `[1.3]` in a new conversation.
- `/tree note <finding>` records an observation while keeping the question open.
- **复制续接上下文** (Copy context) in either UI collects the question path, background, notes, child conclusions, and references to paste into another chat.

## Build from source

Skip this section if you [downloaded a release](#download-and-install). Development requires Node.js 20+ and pnpm 9+. On Windows the build uses the .NET Framework C# compiler included with the system. From the repository root, run

```bash
pnpm install
pnpm test
pnpm run typecheck
pnpm run build
```

| Command | Purpose |
| --- | --- |
| `pnpm run web` | Start a foreground server at [127.0.0.1:3721](http://127.0.0.1:3721/). Stop with `Ctrl+C`. |
| `pnpm run install:tray` | Install desktop and Start menu shortcuts from source for this Windows user. See [source installation](docs/startup.md) for manual updates. |
| `pnpm run install:codex` | Install the plugin with a CLI supporting `codex plugin marketplace add` and `codex plugin add`. |
| `pnpm run install:agy` | Copy the plugin to `~/.gemini/config/plugins/session-tree` and request a refresh of running services. |
| `pnpm run package:release` | Build the installer, plugin ZIP, CLI tarball and checksums in `dist/release/` on Windows x64. Requires npm, a signed official x64 Node.js binary and network access to fetch the matching checksum and license. |

For manual installation on Windows, copy the built `plugins/antigravity` directory to `%USERPROFILE%\.gemini\config\plugins\session-tree`. Open `customization://session-tree` in Antigravity to check its status.

## Architecture and repository layout

```mermaid
flowchart LR
    Skills["Skills & Hooks (/subq, /back, /tree)"] --> MCP["@session-tree/mcp-server (st_* tools)"]
    MCP --> Core["@session-tree/core (.session-tree/tree.json & TREE.md)"]
    MCP --> Adapter["AgentAdapter"]
    Adapter --> Agy["@session-tree/adapter-antigravity (ConversationService)"]
    Adapter --> Codex["@session-tree/adapter-codex (Desktop / CLI)"]
    Web["Local web app (127.0.0.1)"] --> Service["SessionTreeService"]
    UI["Antigravity Sidecar"] --> Service
    Service --> Core
    Service --> Adapter
```

```text
SessionTree/
├── packages/
│   ├── core/                   # Schemas, atomic storage, tree operations, export, context
│   ├── adapters/
│   │   ├── antigravity/        # ConversationService and lifecycle hooks
│   │   └── codex/              # App Server, desktop links, CLI commands, hooks
│   ├── mcp-server/             # Shared service, MCP tools, local HTTP server
│   └── ui/                     # Web UI and Antigravity Sidecar backend
├── skills/                     # Source for subq, back, and tree
├── plugins/
│   ├── antigravity/            # Antigravity plugin and Sidecar
│   └── codex/                  # Local plugin, skills, MCP, and hooks
└── scripts/                    # Builds, installers, and release packaging
```

### Adding an agent

Follow the [agent adapter guide](docs/agent-adapters.md) (Chinese) to implement native forks, cross-agent conversations, and registration of existing branches separately. The web app, panel, and both MCP hosts share `SessionTreeService.branchSubquestion`.

### MCP tools

| Tool | Purpose |
| --- | --- |
| `st_create_root` | Create a root, bind a conversation, and synchronize its title and group when supported. |
| `st_branch_subquestion` | Fork the current conversation or start a cross-agent child and return its link. |
| `st_manage_session` | Inspect conversation history, set a current conversation, or hand off to another agent. |
| `st_resolve_node` | Mark a question resolved or parked, save the conclusion and artifact paths, and return the parent link. |
| `st_get_tree` | Return a navigable tree or subtree with statuses. |
| `st_get_node_context` | Read ancestors, child conclusions, and a prompt to resume the discussion. |
| `st_bind_session` | Attach a conversation to an existing node. |
| `st_update_node` | Edit a question, change or reopen its status, and update notes or references. |
| `st_delete_node` | Remove a node and its descendants and renumber remaining siblings and subtrees. |

## Roadmap

- [x] **v0.1** — Tree storage, MCP, three chat commands, automatic conclusion sync, Markdown export, and Antigravity installation.
- [x] **v0.2** — Interactive Antigravity panel, navigation, highlighting, and recovery after conversation deletion.
- [x] **[v1.0.0](./CHANGELOG.md#100---2026-12-30)** — Codex desktop and CLI, the shared list and mind map, branching across agents, and a Windows tray that restores your last view.
- [x] **[v2.0.0](./CHANGELOG.md#200---2026-12-31)** — Unified Windows installer/upgrader, cross-platform `npx` CLI, native folder picker & default notebooks, visual Client Doctor, inline conclusion drafts, and panel-to-web deep link.
- [ ] Add adapters for Claude Code, Gemini CLI, Cursor, and other agents.

## License

[MIT License](./LICENSE)
