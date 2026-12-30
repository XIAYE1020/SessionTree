import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import manifest from '../package.json' with { type: 'json' };
import {
  compressDiscussion,
  sessionOpenUri,
  type CreateChildSessionRequest,
  type CreateChildSessionResult,
  type ForkSessionRequest,
} from '@session-tree/core';
import { CodexAdapter } from './index.js';
import { resolveWindowsCodex } from './cli.js';

type RpcResult = {
  requiresOpenaiAuth?: boolean;
  account?: unknown;
  thread?: { id?: string; forkedFromId?: string | null };
  turn?: { id?: string };
  data?: { items?: { type: string; text?: string; phase?: string; content?: {type: string; text?: string}[] }[] }[];
};
type Pending = { resolve: (value: RpcResult) => void; reject: (reason: Error) => void };
type Launch = () => ChildProcessWithoutNullStreams;
type TurnOutcome = 'completed' | 'failed' | 'running';

async function codexLauncher(): Promise<Launch> {
  const command = process.platform === 'win32' ? await resolveWindowsCodex() : { file: 'codex', args: [] };
  const env = { ...process.env };
  delete env.CODEX_THREAD_ID;
  delete env.CODEX_SESSION_ID;
  if (command.args.length && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  return () => spawn(command.file, [...command.args, 'app-server', '--listen', 'stdio://'], {
    windowsHide: true, env, stdio: 'pipe',
  });
}

/** Own one connection for the first turn. Closing stdin at turn/start cancels generation. */
class DesktopThread {
  private seq = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  private finished?: TurnOutcome;
  private started = false;
  private threadId?: string;
  private settle!: (outcome: TurnOutcome) => void;
  readonly outcome = new Promise<TurnOutcome>(resolve => { this.settle = resolve; });
  private timeout: NodeJS.Timeout;
  private readonly proc: ChildProcessWithoutNullStreams;

  constructor(launch: Launch) {
    const proc = this.proc = launch();
    proc.stderr.resume();
    this.timeout = setTimeout(() => this.close('Codex 启动超时，请检查登录和网络状态。'), 45_000);
    proc.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') this.close('找不到 Codex 可执行文件 (ENOENT)，请检查 Codex 安装位置。');
      else if (err.code === 'EACCES' || err.code === 'EPERM') this.close('系统拒绝启动 Codex (' + err.code + ')，请检查执行权限。');
      else this.close('Codex 进程启动失败 (' + (err.code ?? 'unknown') + ')。');
    });
    proc.stdin.on('error', () => this.close('Codex App Server 已断开，无法写入请求。'));
    proc.once('close', (code, signal) => {
      if (!this.closed) this.close('Codex App Server 意外退出，退出码或信号为 ' + (code ?? signal ?? 'unknown') + '。');
      this.settle(this.finished ?? 'failed');
    });
    createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.method === 'turn/completed' && msg.params?.threadId === this.threadId && this.threadId) {
        this.finished = msg.params.turn?.status === 'completed' ? 'completed' : 'failed';
        if (this.started) this.close();
      }
      if (msg?.id == null) return;
      if (msg.method) {
        // Never grant tool, permission or credential requests on the user's behalf.
        if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(msg.method)) {
          this.send({ id: msg.id, result: { decision: 'decline' } });
        } else {
          this.send({ id: msg.id, error: { code: -32601, message: 'Continue in the desktop client.' } });
        }
        return;
      }
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.error) pending.reject(new Error(String(msg.error.message || 'Codex 请求失败').slice(0, 250)));
      else pending.resolve(msg.result);
    });
  }

  private send(data: object) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
  }

  private rpc(method: string, params: object): Promise<RpcResult> {
    if (this.closed) return Promise.reject(new Error('Codex 连接已关闭。'));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  private close(reason = 'Codex 对话已结束。') {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timeout);
    for (const rpc of this.pending.values()) rpc.reject(new Error(reason));
    this.pending.clear();
    this.proc.stdin.end();
    // Let Codex flush the turn before the desktop reads the same thread.
    if (this.proc.pid && this.proc.exitCode === null) {
      const kill = setTimeout(() => this.proc.kill(), this.finished ? 2000 : 0);
      kill.unref();
      this.proc.once('exit', () => clearTimeout(kill));
    }
  }

  private async initialize() {
    await this.rpc('initialize', { clientInfo: { name: 'session_tree', title: 'SessionTree', version: manifest.version } });
    this.send({ method: 'initialized' });
  }

  async summarize(threadId: string) {
    try {
      if (!sessionOpenUri('codex', threadId)) throw new Error('无效的 Codex 线程 ID。');
      await this.initialize();
      const result = await this.rpc('thread/turns/list', {
        threadId, itemsView: 'full', sortDirection: 'desc', limit: 6,
      });
      const messages: { user?: string; answer?: string }[] = [];
      for (const turn of (result.data ?? []).reverse()) {
        for (const item of turn.items ?? []) {
          if (item.type === 'userMessage') {
            messages.push({ user: item.content?.filter(c => c.type === 'text').map(c => c.text).join(' ') });
          } else if (item.type === 'agentMessage' && item.phase !== 'commentary') {
            messages.push({ answer: item.text });
          }
        }
      }
      return compressDiscussion(messages);
    } finally {
      this.close();
    }
  }

  async start(cwd: string, req: CreateChildSessionRequest, forkFrom?: string) {
    try {
      if (!req.initialPrompt && forkFrom === undefined) throw new Error('缺少子问题内容。');
      if (forkFrom !== undefined && !sessionOpenUri('codex', forkFrom)) {
        throw new Error('无效的 Codex 父线程 ID。');
      }
      await this.initialize();
      const account = await this.rpc('account/read', { refreshToken: false });
      if (account?.requiresOpenaiAuth && !account.account) throw new Error('请先登录 Codex，再创建对话。');
      const { thread } = forkFrom === undefined
        ? await this.rpc('thread/start', { cwd, ephemeral: false })
        : await this.rpc('thread/fork', { threadId: forkFrom, cwd, ephemeral: false, excludeTurns: true });
      // Forked threads can share the root's sessionId. Only thread.id identifies the child.
      const id = thread?.id;
      if (typeof id !== 'string' || !sessionOpenUri('codex', id)) {
        throw new Error('Codex 没有返回有效的线程 ID。');
      }
      if (forkFrom && (id === forkFrom || (thread?.forkedFromId && thread.forkedFromId !== forkFrom))) {
        throw new Error('Codex 原生 Fork 未返回所选父线程的独立子线程。');
      }
      this.threadId = id;
      if (req.initialPrompt) {
        const result = await this.rpc('turn/start', {
          threadId: id, input: [{ type: 'text', text: req.initialPrompt, text_elements: [] }],
        });
        if (!result?.turn?.id) throw new Error('Codex 未确认收到子问题。');
      } else {
        this.finished = 'completed';
      }
      // A title update is optional. Never recreate an accepted turn if it fails.
      await Promise.race([
        this.rpc('thread/name/set', { threadId: id, name: req.title }).catch(() => {}),
        new Promise((done) => setTimeout(done, 1200).unref()),
      ]);
      clearTimeout(this.timeout);
      this.started = true;
      if (this.finished) this.close();
      else if (!this.closed) this.timeout = setTimeout(() => this.close(), 60 * 60_000);
      return id;
    } catch (error) {
      this.close();
      throw error;
    }
  }
}

// All interactive entry points use the same native thread operations.
export class CodexDesktopAdapter extends CodexAdapter {
  private readonly starting = new Map<string, Promise<TurnOutcome>>();

  constructor(private readonly cwd: string, private readonly launch?: Launch) {
    super();
  }

  // Opening the URI immediately after turn/start can race the desktop's
  // thread index. Commit the binding first, then give short turns time to finish.
  async waitForHandoff(sessionId: string, limitMs = 15_000): Promise<TurnOutcome> {
    const outcome = this.starting.get(sessionId);
    if (!outcome) return 'completed';
    this.starting.delete(sessionId);
    return Promise.race([outcome, delay(limitMs, 'running' as const, { ref: false })]);
  }

  async summarizeSession(threadId: string) {
    return new DesktopThread(this.launch ?? await codexLauncher()).summarize(threadId);
  }

  override getCapabilities() {
    return { ...super.getCapabilities(), canCreateSession: true, canForkSession: true, canAutoPromptNewSession: true };
  }

  override createChildSession(req: CreateChildSessionRequest): Promise<CreateChildSessionResult> {
    return this.launchSession(req);
  }

  override forkSession(req: ForkSessionRequest): Promise<CreateChildSessionResult> {
    return this.launchSession(req, req.parentSessionId);
  }

  private async launchSession(req: CreateChildSessionRequest, forkFrom?: string): Promise<CreateChildSessionResult> {
    const thread = new DesktopThread(this.launch ?? await codexLauncher());
    const sessionId = await thread.start(this.cwd, req, forkFrom);
    this.starting.set(sessionId, thread.outcome);
    return {
      created: true,
      session: {
        agentType: 'codex', sessionId, openUri: sessionOpenUri('codex', sessionId),
        status: 'active', role: 'primary', titleSnapshot: req.title, boundAt: new Date().toISOString(),
      },
    };
  }
}
