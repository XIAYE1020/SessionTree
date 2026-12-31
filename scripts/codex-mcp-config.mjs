import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

function isFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function normPath(p, platform = process.platform) {
  const full = resolve(p.replace(/^\\\\\?\\/, ''));
  return platform === 'win32' ? full.toLowerCase() : full;
}

export function resolveManagedPluginsRoot(env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local');
    return join(localAppData, 'SessionTree', 'plugins');
  }
  return join(homedir(), '.session-tree', 'plugins');
}

export function resolveInstallerNodePath(env = process.env, platform = process.platform) {
  const localAppData =
    platform === 'win32'
      ? env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local')
      : null;
  const bundledNode = localAppData ? join(localAppData, 'SessionTree', 'app', 'node.exe') : null;
  const bundledNorm = bundledNode ? normPath(bundledNode, platform) : null;

  const sep = platform === 'win32' ? ';' : delimiter;
  const entries = (env.PATH ?? env.Path ?? '')
    .split(sep)
    .map((item) => item.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
  if (platform !== 'win32') {
    for (const extra of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      if (!entries.includes(extra)) entries.push(extra);
    }
  }

  const bin = platform === 'win32' ? 'node.exe' : 'node';
  for (const dir of entries) {
    const candidate = join(dir, bin);
    if (!isFile(candidate)) continue;
    if (bundledNorm && normPath(candidate, platform) === bundledNorm) continue;
    if (!process.versions.electron && normPath(candidate, platform) === normPath(process.execPath, platform)) {
      const major = Number(process.versions.node.split('.')[0]);
      if (major >= 20) return candidate;
      continue;
    }
    const res = spawnSync(candidate, ['-p', 'process.versions.node'], {
      encoding: 'utf8',
      timeout: 3500,
      windowsHide: true,
    });
    if (res.status === 0 && res.stdout) {
      const major = Number(res.stdout.trim().replace(/^v/i, '').split('.')[0]);
      if (major >= 20) return candidate;
    }
  }

  if (bundledNode && isFile(bundledNode)) {
    return bundledNode;
  }
  return process.execPath;
}

export function renderAntigravityMcpJson(nodeCommand) {
  return (
    JSON.stringify(
      {
        mcpServers: {
          'session-tree': {
            command: nodeCommand,
            args: ['${PLUGIN_ROOT}/dist/mcp-server.mjs', '--data-dir=${PLUGIN_DATA}'],
          },
        },
      },
      null,
      2,
    ) + '\n'
  );
}

export function renderAntigravityHooksJson(nodeCommand, platform = process.platform) {
  const command =
    nodeCommand === 'node'
      ? 'node ./dist/hook-cli.mjs'
      : platform === 'win32'
        ? `"${nodeCommand.replaceAll('"', '')}" ./dist/hook-cli.mjs`
        : `'${nodeCommand.replaceAll("'", "'\\''")}' ./dist/hook-cli.mjs`;
  return (
    JSON.stringify(
      {
        'session-tree-lifecycle': {
          SessionStart: [{ type: 'command', command, timeout: 10 }],
          PreInvocation: [{ type: 'command', command, timeout: 10 }],
        },
      },
      null,
      2,
    ) + '\n'
  );
}

export function renderCodexHooksJson(nodeCommand, platform = process.platform) {
  const command =
    nodeCommand === 'node'
      ? 'node "${PLUGIN_ROOT}/dist/hook-cli.mjs"'
      : platform === 'win32'
        ? `& '${nodeCommand.replaceAll("'", "''")}' "\${PLUGIN_ROOT}/dist/hook-cli.mjs"`
        : `'${nodeCommand.replaceAll("'", "'\\''")}' "\${PLUGIN_ROOT}/dist/hook-cli.mjs"`;
  return (
    JSON.stringify(
      {
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command, timeout: 10 }] }],
          UserPromptSubmit: [{ hooks: [{ type: 'command', command, timeout: 10 }] }],
        },
      },
      null,
      2,
    ) + '\n'
  );
}

// Codex expands PLUGIN_ROOT in hook commands, but passes stdio arguments
// literally. The working directory of a shared MCP process can also vary.
export function configureCodexMcp(source, runtimeRoot, nodeCommand = process.execPath) {
  const file = join(source, '.mcp.json');
  const content =
    JSON.stringify(
      {
        mcpServers: {
          'session-tree': {
            command: nodeCommand,
            args: [join(runtimeRoot, 'dist', 'mcp-server.mjs')],
          },
        },
      },
      null,
      2,
    ) + '\n';
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return false;
  writeFileSync(file, content);
  return true;
}
