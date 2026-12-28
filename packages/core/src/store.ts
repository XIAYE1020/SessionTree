import { existsSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  SESSION_TREE_DIR,
  SessionTreeDocumentSchema,
  TREE_JSON_FILENAME,
  TREE_MD_FILENAME,
  type AgentType,
  type QuestionNode,
  type SessionTreeDocument,
} from './schema.js';
import { renderTreeMarkdown } from './markdown.js';
import {
  collectUnsyncedChildConclusions,
  findNodeBySessionId,
  markChildrenSyncedToParent,
} from './tree-engine.js';
import { withTreeWriteLock } from './tree-lock.js';

type Transaction<T> = { doc: SessionTreeDocument | null; result: T };

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Writes a file atomically via a sibling temporary file + rename,
 * with brief retry on Windows EPERM/EACCES transient file locks.
 */
export async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const tmpSuffix = `${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = `${targetPath}.${tmpSuffix}`;
  await writeFile(tmpPath, content, 'utf8');

  let lastErr: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rename(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        await sleep(20 * (attempt + 1));
        continue;
      }
      break;
    }
  }

  // Cleanup tmp file if rename persistently failed
  try {
    await rm(tmpPath, { force: true });
  } catch {
    // ignore cleanup errors
  }
  throw lastErr;
}

export class SessionTreeStore {
  readonly workspacePath: string;
  readonly dirPath: string;
  readonly jsonPath: string;
  readonly markdownPath: string;

  constructor(workspacePath: string) {
    this.workspacePath = resolve(workspacePath);
    this.dirPath = join(this.workspacePath, SESSION_TREE_DIR);
    this.jsonPath = join(this.dirPath, TREE_JSON_FILENAME);
    this.markdownPath = join(this.dirPath, TREE_MD_FILENAME);
  }

  exists(): boolean {
    return existsSync(this.jsonPath);
  }

  async load(): Promise<SessionTreeDocument | null> {
    if (!existsSync(this.jsonPath)) {
      return null;
    }
    const raw = await readFile(this.jsonPath, 'utf8');
    const parsedJson = JSON.parse(raw) as unknown;
    return SessionTreeDocumentSchema.parse(parsedJson);
  }

  /** Create a tree or re-render it unchanged. To replace it, pass the original
   * snapshot as expected, or use transact() to edit the latest version. */
  async save(doc: SessionTreeDocument, expected?: SessionTreeDocument) {
    return withTreeWriteLock(this.dirPath, async () => {
      const current = await this.load();
      // Sync markers can change without advancing revision. Compare the full snapshot.
      if (current || expected) {
        // Match disk semantics for optional undefined fields. Legacy migration
        // can insert a sync field in a different order without changing its value.
        const base = SessionTreeDocumentSchema.parse(JSON.parse(JSON.stringify(expected ?? doc)));
        if (!isDeepStrictEqual(current, base)) {
          throw new Error('SessionTree write conflict: reload the tree and retry with transact().');
        }
      }
      return this.persist(doc);
    });
  }

  private async persist(doc: SessionTreeDocument) {
    const validated = SessionTreeDocumentSchema.parse(doc);

    const jsonText = `${JSON.stringify(validated, null, 2)}\n`;
    const mdText = renderTreeMarkdown(validated, { includeDetailedArchive: true });

    await writeFileAtomic(this.jsonPath, jsonText);
    await writeFileAtomic(this.markdownPath, mdText);

    return {
      jsonPath: this.jsonPath,
      markdownPath: this.markdownPath,
    };
  }

  /**
   * Serialize the entire read-modify-write across MCP, Sidecar and hook processes.
   * Keep host RPCs outside the callback. Return doc: null to skip an unnecessary write.
   */
  async transact<T>(
    mutator: (current: SessionTreeDocument | null) => Promise<Transaction<T>> | Transaction<T>,
  ): Promise<T> {
    return withTreeWriteLock(this.dirPath, async () => {
      const { doc, result } = await mutator(await this.load());
      if (doc) await this.persist(doc);
      return result;
    });
  }

  /** Read and acknowledge exactly the child revisions returned to this caller. */
  async consumeChildConclusions(
    snapshot: SessionTreeDocument,
    parentId: string,
    sessionId?: string,
    agent: AgentType = 'antigravity',
  ): Promise<{ doc: SessionTreeDocument; children: QuestionNode[] }> {
    // Most turns have nothing to inject. Avoid locking or rewriting the tree in that case.
    if (!collectUnsyncedChildConclusions(snapshot, parentId, agent).length) {
      return { doc: snapshot, children: [] };
    }
    return this.transact((latest) => {
      if (
        !latest ||
        latest.treeId !== snapshot.treeId ||
        !latest.nodes[parentId] ||
        (sessionId && findNodeBySessionId(latest, sessionId, false, agent)?.id !== parentId)
      ) {
        throw new Error('SessionTree parent changed during sync. Reload the tree and retry.');
      }
      // Another consumer may have won the race, or a newer conclusion may have arrived.
      const children = collectUnsyncedChildConclusions(latest, parentId, agent);
      const doc = markChildrenSyncedToParent(latest, children.map((child) => child.id), undefined, agent);
      return { doc: doc === latest ? null : doc, result: { doc, children } };
    });
  }
}
