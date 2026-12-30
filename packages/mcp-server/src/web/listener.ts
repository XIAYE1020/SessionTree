import { once } from 'node:events';
import type { Server } from 'node:http';
import type { Readable } from 'node:stream';

/** Only the tray owns this pipe. Browser tabs and HTTP clients cannot stop the server. */
export async function listenWebServer(server: Server, port: number, owner?: Readable) {
  async function bind(requested: number) {
    const listening = once(server, 'listening');
    server.listen(requested, '127.0.0.1');
    await listening;
  }
  try {
    await bind(port);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!owner || !port || (code !== 'EADDRINUSE' && code !== 'EACCES')) throw error;
    await bind(0);
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法确定网页服务地址。');
  if (owner) {
    // Close the listener on exit or a tray crash. Do not call process.exit():
    // active requests and Codex's stdio child keep Node alive until they finish.
    const stop = () => { if (server.listening) server.close(); };
    owner.once('close', stop);
    owner.once('end', stop);
    owner.once('error', stop);
    owner.resume();
    if (owner.destroyed || owner.readableEnded) stop();
  }
  return address.port;
}
