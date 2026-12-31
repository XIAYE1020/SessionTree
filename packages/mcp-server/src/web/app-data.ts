import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  SessionTreeStore,
  addRootNode,
  branchChildNode,
  createEmptyTree,
  resolveOrParkNode,
  updateNode,
  writeFileAtomic,
  type SessionTreeDocument,
} from '@session-tree/core';

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export interface AppDataEnvOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

export function resolveSessionTreeAppDataDir(options: AppDataEnvOptions = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local');
    return join(localAppData, 'SessionTree');
  }
  return join(home, '.session-tree');
}

export function resolveNotebooksDir(appDataDir: string): string {
  return join(appDataDir, 'notebooks');
}

export function resolveDemoWorkspaceDir(appDataDir: string): string {
  return join(appDataDir, 'demo');
}

export function resolveManagedPluginsDir(appDataDir: string): string {
  return join(appDataDir, 'plugins');
}

export function resolveBundledAppDir(appDataDir: string): string {
  return join(appDataDir, 'app');
}

export function resolveBundledNodePath(
  appDataDir: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  return platform === 'win32' ? join(resolveBundledAppDir(appDataDir), 'node.exe') : null;
}

export interface WebRuntimeRecord {
  port: number;
  pid: number;
  startedAt: string;
  // Pre-2.0 records do not identify the owner or its build.
  mode?: 'tray' | 'daemon' | 'foreground';
  version?: string;
}

export function resolveWebRuntimePath(appDataDir: string): string {
  return join(appDataDir, 'web-runtime.json');
}

export function parseWebRuntimeRecord(parsed: Partial<WebRuntimeRecord> | null): WebRuntimeRecord | null {
  if (!parsed) return null;
  const { port, pid, startedAt, mode, version } = parsed;
  if (
    typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 ||
    typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1 || pid > 0x7fffffff ||
    typeof startedAt !== 'string' || !Number.isFinite(Date.parse(startedAt))
  ) return null;
  return {
    port, pid, startedAt,
    ...(mode === 'tray' || mode === 'daemon' || mode === 'foreground' ? { mode } : {}),
    ...(typeof version === 'string' && version ? { version } : {}),
  };
}

export async function writeWebRuntimeRecord(
  appDataDir: string,
  record: WebRuntimeRecord,
): Promise<void> {
  await mkdir(appDataDir, { recursive: true });
  await writeFileAtomic(
    resolveWebRuntimePath(appDataDir),
    JSON.stringify(record, null, 2) + '\n',
  );
}

export async function readWebRuntimeRecord(appDataDir?: string): Promise<WebRuntimeRecord | null> {
  if (!appDataDir) return null;
  try {
    const raw = await readFile(resolveWebRuntimePath(appDataDir), 'utf8');
    return parseWebRuntimeRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function removeWebRuntimeRecord(
  appDataDir?: string,
  expectedPid = process.pid,
  expectedPort?: number,
): Promise<void> {
  if (!appDataDir) return;
  const runtimePath = resolveWebRuntimePath(appDataDir);
  const current = await readWebRuntimeRecord(appDataDir);
  if (current?.pid !== expectedPid || (expectedPort !== undefined && current.port !== expectedPort)) return;
  await rm(runtimePath, { force: true }).catch(() => {});
}

export function removeWebRuntimeRecordSync(
  appDataDir?: string,
  expectedPid = process.pid,
  expectedPort?: number,
): void {
  if (!appDataDir) return;
  const runtimePath = resolveWebRuntimePath(appDataDir);
  try {
    const current = parseWebRuntimeRecord(JSON.parse(readFileSync(runtimePath, 'utf8')));
    if (current?.pid !== expectedPid || (expectedPort !== undefined && current.port !== expectedPort)) return;
    unlinkSync(runtimePath);
  } catch {
    // ignore missing or locked runtime file during shutdown
  }
}

export function sanitizeNotebookFolderName(rawTitle: string): string {
  const cleaned = rawTitle
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const truncated = Array.from(cleaned).slice(0, 60).join('').replace(/[.\s]+$/g, '');
  if (!truncated || truncated === '.' || truncated === '..') {
    return '科研课题';
  }
  if (WINDOWS_RESERVED_NAME.test(truncated)) {
    return `课题-${truncated}`;
  }
  return truncated;
}

export async function allocateNotebookDirectory(notebooksDir: string, rawTitle: string): Promise<string> {
  await mkdir(notebooksDir, { recursive: true });
  const root = await realpath(notebooksDir);
  const base = sanitizeNotebookFolderName(rawTitle);

  for (let suffix = 1; suffix <= 200; suffix += 1) {
    const folderName = suffix === 1 ? base : `${base}-${suffix}`;
    const candidate = join(root, folderName);
    if (dirname(resolve(candidate)) !== root) {
      throw new Error('无效的课题名称。');
    }
    try {
      await mkdir(candidate);
      return await realpath(candidate);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') continue;
      throw err;
    }
  }

  const fallback = join(root, `${base}-${randomBytes(3).toString('hex')}`);
  await mkdir(fallback);
  return await realpath(fallback);
}

export function isNotebookWorkspace(
  notebooksDir: string | undefined,
  workspacePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!notebooksDir) return false;
  const parent = dirname(resolve(workspacePath));
  const target = resolve(notebooksDir);
  return platform === 'win32'
    ? parent.toLowerCase() === target.toLowerCase()
    : parent === target;
}

export async function listExistingNotebooks(notebooksDir?: string): Promise<string[]> {
  if (!notebooksDir || !existsSync(notebooksDir)) return [];
  try {
    const root = await realpath(notebooksDir);
    const entries = await readdir(root, { withFileTypes: true });
    const folders: string[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = join(root, entry.name);
      if (new SessionTreeStore(candidate).exists()) {
        folders.push(candidate);
      }
    }
    return folders;
  } catch {
    return [];
  }
}

export function buildDemoTreeDocument(now = '2026-01-15T09:00:00.000Z'): SessionTreeDocument {
  let doc = createEmptyTree('示例课题：长上下文推理注意力稀疏性', now);
  const root = addRootNode(doc, {
    title: '长上下文推理中注意力稀疏化的精度边界',
    question: '在 128K 上下文推理中，如何在不损失多跳推理准确率的前提下降低注意力计算开销？',
    contextSummary: '示例课题（只读沙盒）：可自由切换「列表 / 导图」视图、拖拽缩放、筛选状态或点击「分叉子问题」体验交互。',
    tags: ['示例课题'],
    now,
  });
  doc = updateNode(root.doc, {
    nodeId: root.node.id,
    appendNotes: ['主线聚焦算法侧注意力分布规律，硬件内核优化拆至独立分支按需推进。'],
    now,
  }).doc;

  const c1 = branchChildNode(doc, {
    parentId: root.node.id,
    title: '不同层级的注意力头稀疏度分布是否一致？',
    question: '浅层与中深层 Transformer 注意力头的熵分布是否存在显著差异，能否分层设定保留比例？',
    contextSummary: '继承自 [1]：先明确分层稀疏特征，再决定掩码策略。',
    now,
  });
  doc = resolveOrParkNode(c1.doc, {
    nodeId: c1.node.id,
    status: 'resolved',
    conclusionSummary: '浅层呈宽分布不宜激进裁剪；第 8 层起 Top-8% 关键位置即可保留 99.1% 注意力权重。',
    references: [{ path: 'notes/layer-entropy.md', label: '各层注意力熵统计摘要' }],
    now,
  }).doc;

  const c2 = branchChildNode(doc, {
    parentId: root.node.id,
    title: '动态块稀疏掩码在数学证明任务上的退化原因',
    question: '采用块级 Top-K 掩码后，GSM8K 与多步定理证明准确率下降 3.4%，退化来自哪一类依赖丢失？',
    contextSummary: '基于 [1.1] 分层保留策略的实测异常展开排查。',
    now,
  });
  doc = c2.doc;

  const c21 = branchChildNode(doc, {
    parentId: c2.node.id,
    title: '跨段落符号定义引用是否落入块摘要盲区？',
    question: '当关键变量定义出现在早期段落尾部而非块均值峰值处时，块代表向量是否会漏检该块？',
    contextSummary: '聚焦 [1.2] 中符号追踪失败的 17 个反例样本。',
    now,
  });
  doc = updateNode(c21.doc, {
    nodeId: c21.node.id,
    appendNotes: ['试着点击右侧或节点上的「分叉子问题」，即可体验从任意子问题继续向下拆解。'],
    now,
  }).doc;

  const c3 = branchChildNode(doc, {
    parentId: root.node.id,
    title: '消费级显卡上块稀疏算子的实际吞吐收益',
    question: '在 RTX 4090 上块大小设为 64 时，自定义稀疏内核相比 FlashAttention-2 能获得多少实测加速？',
    contextSummary: '工程侧可行性评估旁支，避免干扰主线精度验证。',
    now,
  });
  doc = resolveOrParkNode(c3.doc, {
    nodeId: c3.node.id,
    status: 'parked',
    conclusionSummary: '暂搁置：待 [1.2] 解决符号引用召回率退化、确定最终块大小后再做算子基准测试。',
    now,
  }).doc;

  return doc;
}

export async function loadOrCreateDemoTree(appDataDir?: string): Promise<SessionTreeDocument> {
  if (!appDataDir) return buildDemoTreeDocument();
  try {
    const demoDir = resolveDemoWorkspaceDir(appDataDir);
    const store = new SessionTreeStore(demoDir);
    const existing = await store.load();
    if (existing && existing.rootIds.length > 0) return existing;
    await mkdir(demoDir, { recursive: true });
    const seeded = buildDemoTreeDocument();
    await store.save(seeded);
    return seeded;
  } catch {
    return buildDemoTreeDocument();
  }
}
