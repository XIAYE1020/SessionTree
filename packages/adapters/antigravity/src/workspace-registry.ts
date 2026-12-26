import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionTreeStore, findNodeBySessionId, writeFileAtomic } from '@session-tree/core';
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
    await mkdir(dir, { recursive: true });

    const current = loadWorkspaceRegistry(dir);
    const now = new Date().toISOString();

    const filteredWs = current.workspaces.filter(
      (w) => !sameWorkspacePath(w.workspacePath, normWs),
    );
    const workspaces = [{ workspacePath: normWs, lastSeenAt: now }, ...filteredWs].slice(
      0,
      MAX_WORKSPACES,
    );

    const convEntries = Object.entries(current.conversationToWorkspace);
    const convId = opts.conversationId?.trim();
    if (convId) {
      const idx = convEntries.findIndex(([k]) => k === convId);
      if (idx >= 0) convEntries.splice(idx, 1);
      convEntries.push([convId, normWs]);
    }
    const conversationToWorkspace = Object.fromEntries(
      convEntries.slice(-MAX_CONVERSATION_MAPPINGS),
    );

    const projEntries = Object.entries(current.projectToWorkspace);
    const projId = opts.projectId?.trim();
    if (projId) {
      const idx = projEntries.findIndex(([k]) => k === projId);
      if (idx >= 0) projEntries.splice(idx, 1);
      projEntries.push([projId, normWs]);
    }
    const projectToWorkspace = Object.fromEntries(
      projEntries.slice(-MAX_PROJECT_MAPPINGS),
    );

    const next: WorkspaceRegistryData = {
      workspaces,
      conversationToWorkspace,
      projectToWorkspace,
    };

    await writeFileAtomic(join(dir, REGISTRY_FILENAME), `${JSON.stringify(next, null, 2)}\n`);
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
): Promise<{ workspacePath: string | null; knownWorkspaces: string[] }> {
  const reg = loadWorkspaceRegistry(opts.pluginDataDir);
  const candidateList: string[] = [];

  const pushUnique = (raw?: string) => {
    if (!raw) return;
    const norm = normalizeWorkspacePath(raw);
    if (!norm || !existsSync(norm)) return;
    if (!candidateList.some((existing) => sameWorkspacePath(existing, norm))) {
      candidateList.push(norm);
    }
  };

  for (const uri of opts.workspaceUris ?? []) {
    pushUnique(uri);
  }
  for (const entry of reg.workspaces) {
    pushUnique(entry.workspacePath);
  }

  // 1. Explicit selection from UI workspace picker
  if (opts.explicitWorkspacePath) {
    const explicitNorm = normalizeWorkspacePath(opts.explicitWorkspacePath);
    if (explicitNorm && existsSync(explicitNorm)) {
      pushUnique(explicitNorm);
      return { workspacePath: explicitNorm, knownWorkspaces: candidateList };
    }
  }

  // 2. Host-reported active workspace URIs from window.sidecar.getWorkspaceUris()
  if (opts.workspaceUris && opts.workspaceUris.length > 0) {
    const firstFromHost = normalizeWorkspacePath(opts.workspaceUris[0]!);
    if (firstFromHost && existsSync(firstFromHost)) {
      return { workspacePath: firstFromHost, knownWorkspaces: candidateList };
    }
  }

  const convId = opts.conversationId?.trim();
  // 3. Direct conversationId -> workspacePath mapping from hooks/MCP
  if (convId && reg.conversationToWorkspace[convId]) {
    const mapped = normalizeWorkspacePath(reg.conversationToWorkspace[convId]!);
    if (mapped && existsSync(mapped)) {
      return { workspacePath: mapped, knownWorkspaces: candidateList };
    }
  }

  // 4. Scan known workspaces' tree.json for this conversationId (including deleted bindings)
  if (convId) {
    for (const ws of candidateList) {
      try {
        const store = new SessionTreeStore(ws);
        if (!store.exists()) continue;
        const doc = await store.load();
        if (doc && findNodeBySessionId(doc, convId, true)) {
          return { workspacePath: ws, knownWorkspaces: candidateList };
        }
      } catch {
        // skip unreadable workspace
      }
    }
  }

  // 5. ProjectId -> workspacePath mapping
  const projId = opts.projectId?.trim();
  if (projId && reg.projectToWorkspace[projId]) {
    const mapped = normalizeWorkspacePath(reg.projectToWorkspace[projId]!);
    if (mapped && existsSync(mapped)) {
      return { workspacePath: mapped, knownWorkspaces: candidateList };
    }
  }

  // 6. Fallback to most recently seen workspace that has a .session-tree/tree.json, or first candidate
  for (const ws of candidateList) {
    if (new SessionTreeStore(ws).exists()) {
      return { workspacePath: ws, knownWorkspaces: candidateList };
    }
  }

  return {
    workspacePath: candidateList[0] ?? null,
    knownWorkspaces: candidateList,
  };
}
