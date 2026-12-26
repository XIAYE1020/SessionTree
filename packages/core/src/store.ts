import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  SESSION_TREE_DIR,
  SessionTreeDocumentSchema,
  TREE_JSON_FILENAME,
  TREE_MD_FILENAME,
  type SessionTreeDocument,
} from './schema.js';
import { renderTreeMarkdown } from './markdown.js';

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

  async save(doc: SessionTreeDocument): Promise<{ jsonPath: string; markdownPath: string }> {
    const validated = SessionTreeDocumentSchema.parse(doc);
    await mkdir(this.dirPath, { recursive: true });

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
   * Reads latest tree from disk, runs synchronous/async mutator, and saves atomically.
   */
  async transact<T>(
    mutator: (
      current: SessionTreeDocument | null,
    ) => Promise<{ doc: SessionTreeDocument; result: T }> | { doc: SessionTreeDocument; result: T },
  ): Promise<T> {
    const current = await this.load();
    const { doc, result } = await mutator(current);
    await this.save(doc);
    return result;
  }
}
