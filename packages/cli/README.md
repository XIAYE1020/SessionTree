# SessionTree

Tree-structured research discussions for **Codex**, **Antigravity**, and standalone web.

## Quick Start

Requires Node.js 20+. Use the GitHub release URL below. The same name on the public npm registry belongs to a different project.

```bash
npx https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz
```

For regular use, install the CLI once and run the shorter command.

```bash
npm install --global https://github.com/XIAYE1020/SessionTree/releases/download/v2.0.0/session-tree-2.0.0.tgz
session-tree

# Automatically configure Antigravity and/or Codex plugins
session-tree setup

# Check Node runtime and client plugin status
session-tree doctor

# Stop the background local web server
session-tree stop
```

## Options

```bash
session-tree --workspace=/path/to/project
session-tree --port=3722 --no-open
session-tree --foreground
session-tree setup antigravity
session-tree setup codex
```

See the [SessionTree repository](https://github.com/XIAYE1020/SessionTree) for full documentation.

The background service runs from `~/.session-tree/app/` or `%LOCALAPPDATA%\SessionTree\app` on Windows. Clearing the npm cache leaves the running service intact. To update, use the tarball URL from the [latest release](https://github.com/XIAYE1020/SessionTree/releases/latest) in the launch or install command above. Run the new CLI to update the daemon on its existing port. Use Windows Setup to update the tray.
