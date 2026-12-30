import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import { createWebServer } from './server.js';
import { listenWebServer } from './listener.js';

const args = process.argv.slice(2);
const tray = args.includes('--tray');
const isolated = args.includes('--isolated');
const port = Number(args.find((arg) => arg.startsWith('--port='))?.slice(7) ?? 3721);
const workspaces = args.filter((arg) => arg.startsWith('--workspace=')).map((arg) => arg.slice(12));
const server = await createWebServer({
  assets: dirname(fileURLToPath(import.meta.url)),
  workspaces: workspaces.length || tray ? workspaces : [process.cwd()],
  includeKnown: !isolated,
  viewFile: tray && !isolated
    ? join(process.env.LOCALAPPDATA || homedir(), 'SessionTree', 'views.json') : undefined,
  onAntigravityActivity: recordWorkspaceContext,
});
try {
  const bound = await listenWebServer(server, port, tray ? process.stdin : undefined);
  if (tray) console.log('READY ' + bound);
  else console.log(`SessionTree  http://127.0.0.1:${bound}/`);
} catch (error) {
  console.error('SessionTree 启动失败', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
