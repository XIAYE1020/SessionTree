import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CodexAdapter } from '@session-tree/adapter-codex';
import { createSessionTreeMcpServer } from './server.js';
import { SessionTreeService } from './service.js';

// Codex may share a stdio connection across threads. Session IDs belong to
// individual calls, never to the server process or its environment.
const server = createSessionTreeMcpServer(new SessionTreeService(new CodexAdapter()));
await server.connect(new StdioServerTransport());
