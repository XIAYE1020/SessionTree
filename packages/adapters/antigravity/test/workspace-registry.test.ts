import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionTreeStore, addRootNode, createEmptyTree } from '@session-tree/core';
import {
  loadWorkspaceRegistry, processAntigravityHook, recordWorkspaceContext, resolveActiveWorkspace,
} from '../src/index.js';

describe('Antigravity workspace selection', () => {
  let base: string;
  let pluginDataDir: string;
  let scratch: string;
  let project: string;
  const conversationId = 'shared-id';

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'st-workspaces-'));
    pluginDataDir = join(base, 'data');
    scratch = join(base, 'scratch');
    project = join(base, 'web project');
    await Promise.all([mkdir(project), mkdir(scratch)]);
  });
  afterEach(async () => { await rm(base, { recursive: true, force: true }); });

  async function seed(path: string, agentType: 'antigravity' | 'codex', status: 'active' | 'deleted') {
    const root = addRootNode(createEmptyTree('Research'), {
      title: 'Bound node', question: 'Question', session: {
        agentType, status, sessionId: conversationId, role: 'primary', boundAt: new Date().toISOString(),
      },
    });
    const store = new SessionTreeStore(path);
    await store.save(root.doc);
    await recordWorkspaceContext({ pluginDataDir, workspacePath: path });
    return store;
  }

  it('uses a live binding for hooks even when the host and the old cache both point to scratch', async () => {
    const store = await seed(project, 'antigravity', 'active');
    const before = await readFile(store.jsonPath, 'utf8');
    await recordWorkspaceContext({ pluginDataDir, workspacePath: scratch, conversationId });
    const input = { conversationId, workspacePaths: [scratch], hookEventName: 'SessionStart' };
    const opts = { pluginDataDir, env: {} };
    const hook = await processAntigravityHook(input, opts);
    expect(hook).toMatchObject({ injectSteps: [
      { systemMessage: { systemMessage: expect.stringContaining(project) } },
    ] });
    await processAntigravityHook({ ...input, hookEventName: 'PreInvocation' }, opts);
    expect(loadWorkspaceRegistry(pluginDataDir).conversationToWorkspace[conversationId]).toBe(project);
    expect(await readFile(store.jsonPath, 'utf8')).toBe(before);
    expect(new SessionTreeStore(scratch).exists()).toBe(false);
  });

  it('ignores deleted and Codex sessions with the same ID, but follows an active Antigravity binding', async () => {
    await seed(project, 'codex', 'active');
    await seed(join(base, 'old'), 'antigravity', 'deleted');
    const options = { pluginDataDir, conversationId, workspaceUris: [pathToFileURL(scratch).href] };
    expect((await resolveActiveWorkspace(options)).workspacePath).toBe(scratch);
    await seed(join(base, 'live'), 'antigravity', 'active');
    await recordWorkspaceContext({ pluginDataDir, workspacePath: project, conversationId });
    expect((await resolveActiveWorkspace(options)).workspacePath).toBe(join(base, 'live'));
    expect((await resolveActiveWorkspace({ ...options, conversationId: 'unbound' })).workspacePath).toBe(scratch);
    expect((await resolveActiveWorkspace({ ...options, explicitWorkspacePath: project })).workspacePath).toBe(project);
  });

  it('keeps simultaneous web registration and hook records in the same registry', async () => {
    await Promise.all([
      recordWorkspaceContext({ pluginDataDir, workspacePath: project }),
      recordWorkspaceContext({ pluginDataDir, workspacePath: scratch, conversationId }),
    ]);
    const cache = loadWorkspaceRegistry(pluginDataDir);
    expect(cache.workspaces.map(w => w.workspacePath).sort()).toEqual([project, scratch].sort());
    expect(cache.conversationToWorkspace[conversationId]).toBe(scratch);
  });
});
