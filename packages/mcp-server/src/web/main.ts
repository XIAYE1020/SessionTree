import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordWorkspaceContext } from '@session-tree/adapter-antigravity';
import { resolveSessionTreeAppDataDir } from './app-data.js';
import { trackWebRuntime, webIdentity } from './web-runtime.js';
import { createWebServer } from './server.js';
import { listenWebServer } from './listener.js';

const args = process.argv.slice(2);
const tray = args.includes('--tray');
const daemon = args.includes('--daemon');
const isolated = args.includes('--isolated');
const port = Number(args.find((arg) => arg.startsWith('--port='))?.slice(7) ?? 3721);
const workspaces = args.filter((arg) => arg.startsWith('--workspace=')).map((arg) => arg.slice(12));
const appDataDir = isolated ? undefined : resolveSessionTreeAppDataDir();
const runtime = webIdentity(tray ? 'tray' : daemon ? 'daemon' : 'foreground');
const server = await createWebServer({
  runtime,
  assets: dirname(fileURLToPath(import.meta.url)),
  workspaces: workspaces.length || tray || daemon ? workspaces : [process.cwd()],
  includeKnown: !isolated,
  appDataDir,
  viewFile: (tray || daemon) && appDataDir ? join(appDataDir, 'views.json') : undefined,
  onAntigravityActivity: recordWorkspaceContext,
});
try {
  const bound = await listenWebServer(server, port, tray ? process.stdin : undefined);
  if (appDataDir) await trackWebRuntime(server, appDataDir, bound, runtime);
  if (tray) console.log('READY ' + bound);
  else console.log(`SessionTree  http://127.0.0.1:${bound}/`);

  if (!tray) {
    const shutdown = () => {
      if (server.listening) server.close();
      else process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }
} catch (error) {
  if (server.listening) server.close();
  console.error('SessionTree 启动失败', error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
