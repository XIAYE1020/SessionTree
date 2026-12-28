import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import { createWebServer } from './server.js';

const args = process.argv.slice(2);
const port = Number(args.find((arg) => arg.startsWith('--port='))?.slice(7) ?? 3721);
const workspaces = args.filter((arg) => arg.startsWith('--workspace=')).map((arg) => arg.slice(12));
const server = await createWebServer({
  assets: dirname(fileURLToPath(import.meta.url)),
  workspaces: workspaces.length ? workspaces : [process.cwd()],
  includeKnown: !args.includes('--isolated'),
  onAntigravityActivity: recordWorkspaceContext,
});
server.on('error', (error) => {
  console.error('SessionTree 启动失败', error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.log(`SessionTree  http://127.0.0.1:${address.port}/`);
});
