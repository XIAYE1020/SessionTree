import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Codex expands PLUGIN_ROOT in hook commands, but passes stdio arguments
// literally. The working directory of a shared MCP process can also vary.
export function configureCodexMcp(source, runtimeRoot) {
  const file = join(source, '.mcp.json');
  const content = JSON.stringify({
    mcpServers: {
      'session-tree': {
        command: process.execPath,
        args: [join(runtimeRoot, 'dist', 'mcp-server.mjs')],
      },
    },
  }, null, 2) + '\n';
  if (existsSync(file) && readFileSync(file, 'utf8') === content) return false;
  writeFileSync(file, content);
  return true;
}
