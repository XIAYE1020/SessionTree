import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  SessionTreeStore, buildNodeReplayPrompt, getCurrentSession, NodeStatusSchema, SESSION_TREE_DIR, writeFileAtomic,
  type QuestionNode, type SessionBinding,
} from '@session-tree/core';
import { loadWorkspaceRegistry } from '@session-tree/adapter-antigravity';
import { SessionTreeService } from '../service.js';
import { desktopAdapter, desktopService, type DesktopOptions } from '../desktop-service.js';
import {
  allocateNotebookDirectory,
  isNotebookWorkspace,
  listExistingNotebooks,
  loadOrCreateDemoTree,
  resolveDemoWorkspaceDir,
  resolveNotebooksDir,
  type WebRuntimeRecord,
} from './app-data.js';
import {
  runAgentDoctor,
  runAgentSetup,
  type AgentDoctorEnvironment,
  type AgentTarget,
} from './agent-doctor.js';
import { pickNativeFolder, type FolderPickOutcome } from './folder-picker.js';

const ref = z.string().regex(/^n_[0-9a-f]{8}$/);
const treeId = z.string().regex(/^st_[0-9a-f]{8}$/);
const agent = z.enum(['codex', 'antigravity']);
const question = z.string().trim().min(1).max(16000);
const title = z.string().trim().min(1).max(180);
const target = z.object({ treeId, nodeId: ref });
const view = z.object({ path: z.string().max(4096), selection: target.nullable() });
const remember = z.object({ selection: target.nullable(), viewedAt: z.number().finite().nonnegative().optional() });
const launch = target.extend({ agent, expectedSource: z.string().optional(), nodeOnly: z.boolean().optional(), requestId: z.string().uuid() });
const branch = launch.extend({ question });
const edit = target.extend({
  title, question, status: NodeStatusSchema, conclusion: z.string().trim().max(32000),
  note: z.string().trim().max(8000).optional(), updatedAt: z.string(),
});

export interface WebOptions extends DesktopOptions {
  assets: string;
  workspaces: string[];
  /** Captured once at startup, even if the installed package is replaced later. */
  runtime?: Omit<WebRuntimeRecord, 'port'>;
  includeKnown?: boolean;
  /** Base application data directory for default research notebooks and the isolated demo tree. */
  appDataDir?: string;
  /** Optional explicit override for the notebooks root directory. */
  notebooksDir?: string;
  /** Optional folder picker hook for headless tests or custom host integrations. */
  pickFolder?: () => Promise<FolderPickOutcome>;
  /** Optional environment overrides for agent health diagnostics and plugin setup. */
  doctorEnv?: AgentDoctorEnvironment;
  /** Only the tray persists browser positions, separately from project and Agent data. */
  viewFile?: string;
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
  const viewFile = options.viewFile;
  const notebooksDir = options.notebooksDir ?? (options.appDataDir ? resolveNotebooksDir(options.appDataDir) : undefined);
  const demoDir = options.appDataDir ? resolve(resolveDemoWorkspaceDir(options.appDataDir)) : undefined;
  const pickFolder = options.pickFolder ?? (() => pickNativeFolder());
  let pickingFolder: Promise<FolderPickOutcome> | null = null;
  let runningSetup = false;
  const doctorBaseEnv: AgentDoctorEnvironment = {
    appDataDir: options.appDataDir,
    assetsDir: options.assets,
    pluginDataDir: options.pluginDataDir,
    ...options.doctorEnv,
  };
  const views = new Map<string, { selection: z.infer<typeof target> | null; viewedAt: number }>();
  let lastProject: string | undefined;
  let saving = Promise.resolve();
  function isDemoFolder(folder: string) {
    if (!demoDir) return false;
    return process.platform === 'win32'
      ? resolve(folder).toLowerCase() === demoDir.toLowerCase()
      : resolve(folder) === demoDir;
  }
  function registerFolder(folder: string) {
    for (const [key, known] of projects) if (known === folder) return key;
    const key = randomUUID();
    projects.set(key, folder);
    return key;
  }
  async function register(path: string) {
    const folder = await checkProject(path);
    // Only explicit opens publish a workspace to the host.
    await options.onAntigravityActivity?.({ workspacePath: folder });
    return registerFolder(folder);
  }
  for (const path of options.workspaces) await register(resolve(path));
  if (viewFile) {
    const saved = await readFile(viewFile, 'utf8')
      .then(raw => z.array(z.unknown()).parse(JSON.parse(raw)).slice(0, 50)).catch(() => []);
    for (let index = saved.length - 1; index >= 0; index--) {
      const item = view.safeParse(saved[index]);
      if (!item.success) continue;
      const folder = await checkProject(item.data.path).catch(() => null);
      if (!folder) continue;
      const id = registerFolder(folder);
      if (index === 0) lastProject = id;
      // The file is newest first. Times only order clicks in this server run.
      views.set(id, { selection: item.data.selection, viewedAt: -index });
    }
  }
  async function listProjects() {
    // Login can precede either Agent. Discover on a page/picker open, never
    // on the polling timer. Keep IDs stable for other tabs and their drafts.
    const registered = new Set(projects.values());
    const paths = new Set(registered);
    if (options.includeKnown) {
      for (const entry of loadWorkspaceRegistry(options.pluginDataDir).workspaces) {
        if (typeof entry?.workspacePath === 'string') paths.add(entry.workspacePath);
      }
    }
    for (const notebookPath of await listExistingNotebooks(notebooksDir)) {
      paths.add(notebookPath);
    }
    const folders = await Promise.all(Array.from(paths, async path => {
      const folder = await checkProject(path).catch(() => null);
      if (!folder || isDemoFolder(folder)) return null;
      if (registered.has(path)) return folder === path ? folder : null;
      return new SessionTreeStore(folder).exists() ? folder : null;
    }));
    const result = [];
    for (const path of new Set(folders)) {
      if (path) {
        const notebook = isNotebookWorkspace(notebooksDir, path);
        result.push({
          id: registerFolder(path),
          path,
          name: basename(path) || path,
          ...(notebook ? { notebook: true } : {}),
        });
      }
    }
    return result;
  }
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
    if (route === 'projects') {
      const available = await listProjects();
      const recent = available.find(p => p.id === lastProject);
      return { projects: available, remember: !!viewFile, lastProject: recent?.id, ...options.runtime };
    }
    if (route === 'projects/pick-folder') {
      if (!pickingFolder) {
        pickingFolder = pickFolder().finally(() => { pickingFolder = null; });
      }
      const outcome = await pickingFolder;
      if (outcome.status !== 'selected') return outcome;
      const id = await register(outcome.path);
      return {
        status: 'selected' as const,
        id,
        path: projects.get(id)!,
        projects: await listProjects(),
      };
    }
    if (route === 'notebooks/create') {
      if (!notebooksDir) throw new Error('当前隔离运行模式未启用默认科研笔记空间。');
      const input = z.object({
        title,
        question: z.string().trim().max(16000).optional(),
      }).parse(body);
      const notebookPath = await allocateNotebookDirectory(notebooksDir, input.title);
      const service = new SessionTreeService(adapterFor('codex', notebookPath));
      const rootQuestion = input.question || input.title;
      const created = await service.createRoot({
        workspacePath: notebookPath,
        title: input.title,
        question: rootQuestion,
        treeTitle: input.title,
      });
      const id = await register(notebookPath);
      return {
        id,
        path: notebookPath,
        nodeId: (created.data.node as QuestionNode).id,
        projects: await listProjects(),
      };
    }
    if (route === 'demo') {
      return { tree: await loadOrCreateDemoTree(options.appDataDir) };
    }
    if (route === 'agents/doctor') {
      z.object({ targets: z.array(agent).min(1).max(2).optional() }).parse(body ?? {});
      return runAgentDoctor(doctorBaseEnv);
    }
    if (route === 'agents/setup') {
      const input = z.object({
        targets: z.array(agent).min(1).max(2),
        migrateMarketplace: z.boolean().optional(),
      }).parse(body);
      if (runningSetup) {
        throw new Error('正在执行插件安装或修复，请稍候完成后再试。');
      }
      runningSetup = true;
      try {
        return await runAgentSetup(
          { targets: input.targets as AgentTarget[], migrateMarketplace: input.migrateMarketplace },
          doctorBaseEnv,
        );
      } finally {
        runningSetup = false;
      }
    }
    if (route === 'add-project') {
      const { path } = z.object({ path: z.string().trim().min(1).max(4096) }).parse(body);
      const id = await register(path);
      return { id, projects: await listProjects() };
    }
    const { project } = z.object({ project: z.string().uuid() }).parse(body);
    const workspacePath = projects.get(project);
    if (!workspacePath) throw new Error('项目列表已更新，请刷新网页。');
    const receivedAt = performance.timeOrigin + performance.now();
    if (await checkProject(workspacePath) !== workspacePath) {
      throw new Error('项目路径已更改，请重新打开项目。');
    }
    const store = new SessionTreeStore(workspacePath);
    if (route === 'remember' && viewFile) {
      const input = remember.parse(body);
      // Keepalive requests from different tabs can arrive out of order. The
      // browser and server run on the same host. Never accept a future time.
      const viewedAt = Math.min(input.viewedAt ?? receivedAt, receivedAt);
      if ((views.get(project)?.viewedAt ?? -1) > viewedAt) return {};
      views.delete(project);
      views.set(project, { selection: input.selection, viewedAt });
      const ordered = Array.from(views).reverse().sort((a, b) => b[1].viewedAt - a[1].viewedAt);
      lastProject = ordered[0]![0];
      const data = JSON.stringify(ordered.slice(0, 50).map(([id, { selection }]) => ({ path: projects.get(id), selection })));
      saving = saving.catch(() => {}).then(async () => {
        await mkdir(dirname(viewFile), { recursive: true });
        await writeFileAtomic(viewFile, data);
      });
      await saving;
      return {};
    }
    const codex = adapterFor('codex', workspacePath);
    if (route === 'tree') {
      const tree = await store.load();
      const antigravity = adapterFor('antigravity', workspacePath);
      const nativeForkAgents = [codex, antigravity]
        .filter(adapter => adapter.getCapabilities().canForkSession).map(adapter => adapter.agentType);
      const selected = views.get(project)?.selection;
      const lastNode = selected && selected.treeId === tree?.treeId && tree.nodes[selected.nodeId]
        ? selected.nodeId : undefined;
      return { tree, agy: await antigravity.isAvailable(), nativeForkAgents, lastNode };
    }
    const service = new SessionTreeService(codex, {
      sourceAdapter: (host, path) =>
        host === 'codex' || host === 'antigravity' ? adapterFor(host, path) : undefined,
    });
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
    if (route === 'summarize') {
      const session = getCurrentSession(node);
      if (!session || (session.agentType !== 'codex' && session.agentType !== 'antigravity')) {
        return { summary: '', agent: session?.agentType ?? null, hasSession: !!session };
      }
      const sourceAdapter = adapterFor(session.agentType, workspacePath);
      const raw = sourceAdapter.summarizeSession
        ? await sourceAdapter.summarizeSession(session.sessionId).catch(() => '')
        : '';
      return { summary: raw.trim(), agent: session.agentType, hasSession: true };
    }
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
    ['/shared.css', ['shared.css', 'text/css']],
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
