import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  AntigravityAdapter,
  persistRuntimeEndpointFromEnv,
  recordWorkspaceContext,
} from '@session-tree/adapter-antigravity';
import { SessionTreeService } from './service.js';
import { createSessionTreeMcpServer } from './server.js';

export * from './service.js';
export * from './desktop-service.js';
export * from './server.js';
export {
  resolveBundledAppDir,
  resolveSessionTreeAppDataDir,
  resolveWebRuntimePath,
  readWebRuntimeRecord,
  writeWebRuntimeRecord,
  removeWebRuntimeRecord,
  removeWebRuntimeRecordSync,
  type WebRuntimeRecord,
} from './web/app-data.js';
export {
  buildWebFocusUrl,
  ensureAndOpenWebApp,
  openExternalWebUrl,
  probeSessionTreeWeb,
  stopLocalWebService,
  type EnsureAndOpenWebOptions,
  type EnsureAndOpenWebResult,
  type WebFocusTarget,
} from './web/web-launcher.js';

function parseCliArg(prefix: string): string | undefined {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length).trim() || undefined;
    }
  }
  return undefined;
}

export async function startStdioMcpServer(): Promise<void> {
  const pluginDataDir = parseCliArg('--data-dir=');
  await persistRuntimeEndpointFromEnv(pluginDataDir);

  const adapter = new AntigravityAdapter({ pluginDataDir });
  const service = new SessionTreeService(adapter, {
    onWorkspaceActivity: async ({ workspacePath, conversationId, projectId }) => {
      await recordWorkspaceContext({
        workspacePath,
        conversationId,
        projectId,
        pluginDataDir,
      });
    },
  });
  const mcpServer = createSessionTreeMcpServer(service, { pluginDataDir });

  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
}

const isDirectMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  Boolean(process.argv[1]) &&
  /mcp-server[\\/](?:src[\\/])?index\.(mjs|js|ts)$|mcp-server\.(mjs|js)$/.test(process.argv[1]!);

if (isDirectMain) {
  startStdioMcpServer().catch((err) => {
    process.stderr.write(`SessionTree MCP Server fatal error: ${String(err)}\n`);
    process.exit(1);
  });
}
