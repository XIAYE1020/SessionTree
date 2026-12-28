import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  SessionTreeStore, buildNodeReplayPrompt, NodeStatusSchema, SESSION_TREE_DIR,
  type QuestionNode, type SessionBinding,
} from '@session-tree/core';
import { loadWorkspaceRegistry } from '@session-tree/adapter-antigravity';
import { SessionTreeService } from '../service.js';
import { desktopAdapter, desktopService, type DesktopOptions } from '../desktop-service.js';

const ref = z.string().regex(/^n_[0-9a-f]{8}$/);
const treeId = z.string().regex(/^st_[0-9a-f]{8}$/);
const agent = z.enum(['codex', 'antigravity']);
const question = z.string().trim().min(1).max(16000);
const title = z.string().trim().min(1).max(180);
const target = z.object({ treeId, nodeId: ref });
const launch = target.extend({ agent, expectedSource: z.string().optional(), nodeOnly: z.boolean().optional(), requestId: z.string().uuid() });
const branch = launch.extend({ question });
const edit = target.extend({
  title, question, status: NodeStatusSchema, conclusion: z.string().trim().max(32000),
  note: z.string().trim().max(8000).optional(), updatedAt: z.string(),
});

export interface WebOptions extends DesktopOptions {
  assets: string;
  workspaces: string[];
  includeKnown?: boolean;
}

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 256 * 1024) throw new Error('请求内容过长。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function checkProject(path: string) {
  if (!isAbsolute(path)) throw new Error('请填写项目文件夹的绝对路径。');
  if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path)) {
    throw new Error('请指定本机盘符下的项目文件夹。');
  }
  const folder = await realpath(path);
  if (!(await lstat(folder)).isDirectory()) throw new Error('项目路径必须是文件夹。');
  const data = join(folder, SESSION_TREE_DIR);
  for (const item of [data, join(data, 'tree.json'), join(data, 'TREE.md')]) {
    const stat = await lstat(item).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
      return null;
    });
    if (stat && (item === data ? !stat.isDirectory() : !stat.isFile())) {
      throw new Error('问题树目录或文件不能是符号链接或特殊文件。');
    }
  }
  return folder;
}

export async function createWebServer(options: WebOptions) {
  const projects = new Map<string, string>();
  async function register(path: string, announce = true) {
    const folder = await checkProject(path);
    // Publish even an empty project or an existing tab being re-added. Do not
    // associate the current host conversation with a folder the user is browsing.
    if (announce) await options.onAntigravityActivity?.({ workspacePath: folder });
    for (const [key, known] of projects) if (known === folder) return key;
    const key = randomUUID();
    projects.set(key, folder);
    return key;
  }
  for (const path of options.workspaces) await register(resolve(path));
  if (options.includeKnown) {
    for (const entry of loadWorkspaceRegistry().workspaces) {
      if (typeof entry?.workspacePath !== 'string') continue;
      const folder = await checkProject(entry.workspacePath).catch(() => null);
      if (folder && new SessionTreeStore(folder).exists()) await register(folder, false);
    }
  }
  const list = () => Array.from(projects, ([id, path]) => ({ id, path, name: basename(path) || path }));
  const adapterFor = options.adapter ?? desktopAdapter;
  // Keep a short-lived result for retried POSTs. An interrupted HTTP response
  // must not start a second paid turn or append the same child twice.
  const launched = new Map<string, { payload: string; result: Promise<unknown> }>();
  async function start(workspacePath: string, input: z.infer<typeof launch> | z.infer<typeof branch>) {
    const { nodeId, agent, treeId, nodeOnly, expectedSource } = input;
    const runtime = desktopService(agent, workspacePath, options);
    if (!await runtime.adapter.isAvailable()) throw new Error(agent === 'codex'
      ? '请检查本机 Codex CLI 和登录状态。' : '请启动 Antigravity 并启用 SessionTree 插件后重试。');
    let data;
    if ('question' in input) {
      const chars = Array.from(input.question.replace(/\s+/g, ' '));
      ({ data } = await runtime.service.branchSubquestion({
        workspacePath, parentNodeRef: nodeId, expectedTreeId: treeId, expectedSource, nodeOnly,
        question: input.question, title: chars.length > 36 ? chars.slice(0, 35).join('') + '…' : chars.join(''),
        requireSession: true,
      }));
    } else {
      ({ data } = await runtime.manage({ action: 'switch', nodeRef: nodeId, expectedTreeId: treeId, expectedSource, nodeOnly }));
    }
    const sessionId = ((data.spawnedSession ?? data.session) as SessionBinding).sessionId;
    return { nodeId: (data.node as QuestionNode).id, sessionId, agent, navigation: await runtime.open(sessionId) };
  }

  async function api(route: string, body: unknown) {
    if (route === 'projects') return { projects: list() };
    if (route === 'add-project') {
      const { path } = z.object({ path: z.string().trim().min(1).max(4096) }).parse(body);
      const id = await register(path);
      return { id, projects: list() };
    }
    const { project } = z.object({ project: z.string().uuid() }).parse(body);
    const workspacePath = projects.get(project);
    if (!workspacePath) throw new Error('项目列表已更新，请刷新网页。');
    if (await checkProject(workspacePath) !== workspacePath) {
      throw new Error('项目路径已更改，请重新打开项目。');
    }
    const store = new SessionTreeStore(workspacePath);
    const codex = adapterFor('codex', workspacePath);
    if (route === 'tree') {
      const tree = await store.load();
      const antigravity = adapterFor('antigravity', workspacePath);
      const nativeForkAgents = [codex, antigravity]
        .filter(adapter => adapter.getCapabilities().canForkSession).map(adapter => adapter.agentType);
      return { tree, agy: await antigravity.isAvailable(), nativeForkAgents };
    }
    const service = new SessionTreeService(codex);
    if (route === 'root') {
      const input = z.object({ question, title }).parse(body);
      const result = await service.createRoot({ ...input, workspacePath });
      return { nodeId: (result.data.node as QuestionNode).id };
    }
    if (route === 'branch' || route === 'switch') {
      const input = (route === 'branch' ? branch : launch).parse(body);
      const payload = JSON.stringify({ project, route, ...input });
      const cached = launched.get(input.requestId);
      if (cached) {
        if (cached.payload !== payload) throw new Error('分叉请求内容已改变，请重试。');
        return cached.result;
      }
      const result = start(workspacePath, input);
      launched.set(input.requestId, { payload, result });
      setTimeout(() => launched.delete(input.requestId), 10 * 60_000).unref();
      return result;
    }
    const { nodeId, treeId } = target.parse(body);
    const doc = await store.load();
    const node = doc?.nodes[nodeId];
    if (!doc || !node || doc.treeId !== treeId) throw new Error('目标节点已变动，请刷新。');
    if (route === 'open' || route === 'restore') {
      const { agent: host, historySessionId } = target.extend({ agent, historySessionId: z.string().min(1).optional() }).parse(body);
      const runtime = desktopService(host, workspacePath, options);
      const { data } = await runtime.manage({ action: route, nodeRef: nodeId, expectedTreeId: treeId, sessionId: historySessionId });
      return { nodeId, navigation: await runtime.open((data.session as SessionBinding).sessionId) };
    }
    if (route === 'replay') return { text: buildNodeReplayPrompt(doc, node) };
    if (route === 'edit') {
      const input = edit.parse(body);
      await service.updateNodeDetails({
        workspacePath, nodeRef: node.id, title: input.title, question: input.question,
        conclusionSummary: input.conclusion, status: input.status,
        appendNotes: input.note ? [input.note] : undefined, expectedUpdatedAt: input.updatedAt, expectedTreeId: treeId,
      });
      return { nodeId };
    }
    if (route === 'delete') {
      const { revision } = target.extend({ revision: z.number().int() }).parse(body);
      await service.deleteTreeNode({ workspacePath, nodeRef: node.id, expectedRevision: revision, expectedTreeId: treeId });
      return { nodeId: node.parentId };
    }
    throw new Error('未知操作。');
  }

  const files = new Map([
    ['/', ['index.html', 'text/html']], ['/app.js', ['app.js', 'text/javascript']],
    ['/styles.css', ['styles.css', 'text/css']], ['/icons.svg', ['icons.svg', 'image/svg+xml']],
    ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ]);
  return createServer(async (req, res) => {
    const host = `127.0.0.1:${req.socket.localPort}`;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      return json(res, { error: '请求来源不符。' }, 403);
    }
    try {
      const path = (req.url || '/').split('?')[0]!;
      const asset = files.get(path);
      if (req.method === 'GET' && asset) {
        const data = await readFile(join(options.assets, asset[0]!));
        res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' });
        res.end(data);
        return;
      }
      if (req.method !== 'POST' || !path.startsWith('/api/') ||
          req.headers['x-session-tree'] !== 'web' || req.headers['content-type'] !== 'application/json') {
        return json(res, { error: '请求无效。' }, 403);
      }
      const result = await api(path.slice(5), await readBody(req));
      json(res, result);
    } catch (error) {
      const message = error instanceof z.ZodError ? '请检查输入内容、长度和目标节点。'
        : error instanceof Error ? error.message : '请求失败。';
      json(res, { error: message.slice(0, 420) }, 400);
    }
  });
}
