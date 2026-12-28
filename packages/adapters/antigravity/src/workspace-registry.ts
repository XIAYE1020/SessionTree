import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SessionTreeStore, findNodeBySessionId, withTreeWriteLock, writeFileAtomic,
  type QuestionNode, type SessionTreeDocument,
} from '@session-tree/core';
import { resolveDefaultPluginDataDir } from './runtime-endpoint.js';

export interface WorkspaceEntry {
  workspacePath: string;
  lastSeenAt: string;
}

export interface WorkspaceRegistryData {
  workspaces: WorkspaceEntry[];
  conversationToWorkspace: Record<string, string>;
  projectToWorkspace: Record<string, string>;
}

const REGISTRY_FILENAME = 'workspaces.json';
const MAX_WORKSPACES = 50;
const MAX_CONVERSATION_MAPPINGS = 300;
const MAX_PROJECT_MAPPINGS = 100;

function emptyRegistry(): WorkspaceRegistryData {
  return {
    workspaces: [],
    conversationToWorkspace: {},
    projectToWorkspace: {},
  };
}

export function normalizeWorkspacePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('file://')) {
    try {
      return resolve(fileURLToPath(trimmed));
    } catch {
      return '';
    }
  }
  return resolve(trimmed);
}

function sameWorkspacePath(a: string, b: string): boolean {
  return process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

export function loadWorkspaceRegistry(pluginDataDir?: string): WorkspaceRegistryData {
  try {
    const dir = resolveDefaultPluginDataDir(pluginDataDir);
    const filePath = join(dir, REGISTRY_FILENAME);
    if (!existsSync(filePath)) return emptyRegistry();
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<WorkspaceRegistryData>;
    return {
      workspaces: Array.isArray(parsed.workspaces) ? parsed.workspaces : [],
      conversationToWorkspace:
        parsed.conversationToWorkspace && typeof parsed.conversationToWorkspace === 'object'
          ? parsed.conversationToWorkspace
          : {},
      projectToWorkspace:
        parsed.projectToWorkspace && typeof parsed.projectToWorkspace === 'object'
          ? parsed.projectToWorkspace
          : {},
    };
  } catch {
    return emptyRegistry();
  }
}

export interface RecordWorkspaceOptions {
  workspacePath?: string;
  conversationId?: string;
  projectId?: string;
  pluginDataDir?: string;
}

export async function recordWorkspaceContext(opts: RecordWorkspaceOptions): Promise<void> {
  const normWs = opts.workspacePath ? normalizeWorkspacePath(opts.workspacePath) : '';
  if (!normWs) return;

  try {
    const dir = resolveDefaultPluginDataDir(opts.pluginDataDir);
    // The web server, MCP, hooks and Sidecar are separate writers. Atomic rename
    // alone cannot protect the read-modify-write of their shared registry.
    await withTreeWriteLock(dir, async () => {
      const current = loadWorkspaceRegistry(dir);
      const updateMapping = (map: Record<string, string>, key: string | undefined, limit: number) => {
        const entries = Object.entries(map).filter(([id]) => id !== key);
        if (key) entries.push([key, normWs]);
        return Object.fromEntries(entries.slice(-limit));
      };
      const next: WorkspaceRegistryData = {
        workspaces: [
          { workspacePath: normWs, lastSeenAt: new Date().toISOString() },
          ...current.workspaces.filter(w => !sameWorkspacePath(w.workspacePath, normWs)),
        ].slice(0, MAX_WORKSPACES),
        conversationToWorkspace: updateMapping(
          current.conversationToWorkspace, opts.conversationId?.trim(), MAX_CONVERSATION_MAPPINGS,
        ),
        projectToWorkspace: updateMapping(
          current.projectToWorkspace, opts.projectId?.trim(), MAX_PROJECT_MAPPINGS,
        ),
      };
      await writeFileAtomic(join(dir, REGISTRY_FILENAME), `${JSON.stringify(next, null, 2)}\n`);
    });
  } catch {
    // non-fatal cache write
  }
}

export interface ResolveWorkspaceOptions {
  explicitWorkspacePath?: string;
  workspaceUris?: string[];
  conversationId?: string;
  projectId?: string;
  pluginDataDir?: string;
}

export async function resolveActiveWorkspace(
  opts: ResolveWorkspaceOptions,
): Promise<{
  workspacePath: string | null;
  knownWorkspaces: string[];
  binding?: { doc: SessionTreeDocument; node: QuestionNode };
}> {
  const reg = loadWorkspaceRegistry(opts.pluginDataDir);
  const knownWorkspaces: string[] = [];
  const add = (raw?: string) => {
    if (!raw || typeof raw !== 'string') return;
    const norm = normalizeWorkspacePath(raw);
    if (!norm) return;
    const known = knownWorkspaces.find(ws => sameWorkspacePath(ws, norm));
    if (known) return known;
    try {
      if (!statSync(norm, { throwIfNoEntry: false })?.isDirectory()) return;
    } catch { return; }
    knownWorkspaces.push(norm);
    return norm;
  };

  for (const uri of opts.workspaceUris ?? []) add(uri);
  const host = knownWorkspaces[0];
  for (const entry of reg.workspaces) add(entry?.workspacePath);
  const convId = opts.conversationId?.trim();
  const projectId = opts.projectId?.trim();
  const mapped = convId ? add(reg.conversationToWorkspace[convId]) : undefined;
  const project = projectId ? add(reg.projectToWorkspace[projectId]) : undefined;
  const explicit = add(opts.explicitWorkspacePath);
  if (explicit) return { workspacePath: explicit, knownWorkspaces };

  // The host can report scratch even for a bound conversation. Use its cached
  // path as a lookup hint only, and verify a live Antigravity binding on disk.
  if (convId) {
    let historyWorkspace: string | undefined;
    const candidates = mapped ? new Set([mapped, ...knownWorkspaces]) : knownWorkspaces;
    for (const ws of candidates) {
      try {
        const doc = await new SessionTreeStore(ws).load();
        if (!doc) continue;
        const node = findNodeBySessionId(doc, convId, false, 'antigravity');
        if (!node) {
          // Keep the panel in the correct project when viewing history, but
          // never present a historical binding to hooks as the current chat.
          const known = findNodeBySessionId(doc, convId, true, 'antigravity');
          if (known?.sessions.some(s => s.agentType === 'antigravity' && s.sessionId === convId &&
              s.status === 'historical')) historyWorkspace ??= ws;
          continue;
        }
        if (ws !== mapped || !reg.workspaces.some(w => sameWorkspacePath(w.workspacePath, ws))) {
          await recordWorkspaceContext({ workspacePath: ws, conversationId: convId, pluginDataDir: opts.pluginDataDir });
        }
        return { workspacePath: ws, knownWorkspaces, binding: { doc, node } };
      } catch {
        // skip unreadable workspace
      }
    }
    if (historyWorkspace) return { workspacePath: historyWorkspace, knownWorkspaces };
  }

  const workspacePath = host ?? mapped ?? project ??
    knownWorkspaces.find(ws => new SessionTreeStore(ws).exists()) ?? knownWorkspaces[0] ?? null;
  return { workspacePath, knownWorkspaces };
}
