import { randomBytes } from 'node:crypto';
import type {
  AgentType,
  NodeArtifactRef,
  NodeStatus,
  QuestionNode,
  SessionBinding,
  SessionRole,
  SessionTreeDocument,
} from './schema.js';
import { SCHEMA_VERSION, currentBinding, sessionKey } from './schema.js';

function shortHex(bytes = 4): string {
  return randomBytes(bytes).toString('hex');
}

export function generateTreeId(): string {
  return `st_${shortHex(4)}`;
}

export function generateNodeId(): string {
  return `n_${shortHex(4)}`;
}

/**
 * Normalizes human inputs like "[1.2]", "#1.2", "Q1.2", " 1.2 " -> "1.2"
 */
export function normalizeDisplayCode(raw: string): string {
  return raw
    .trim()
    .replace(/^\[|\]$/g, '')
    .replace(/^[#qQ]\s*/, '')
    .trim();
}

export function formatNodeSessionTitle(node: QuestionNode): string {
  const prefix =
    node.status === 'resolved'
      ? `✅ [${node.displayCode}]`
      : node.status === 'parked'
        ? `⏸️ [${node.displayCode}]`
        : `[${node.displayCode}]`;
  return `${prefix} ${node.title}`;
}

export function createEmptyTree(title: string, now = new Date().toISOString()): SessionTreeDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    treeId: generateTreeId(),
    title: title.trim(),
    nextRootSeq: 1,
    revision: 0,
    rootIds: [],
    nodes: {},
    createdAt: now,
    updatedAt: now,
  };
}

export function isSessionActive(binding: SessionBinding): boolean {
  return (binding.status ?? 'active') === 'active';
}

export function getCurrentSession(node: QuestionNode, agent?: AgentType): SessionBinding | undefined {
  const current = currentBinding(node.sessions);
  return !agent || current?.agentType === agent ? current : undefined;
}

// Compatibility for existing adapters. Filtering is always AFTER selecting the current binding.
export const getLatestSession = getCurrentSession;

export function hasDeletedSessionOnly(node: QuestionNode, agent?: AgentType): boolean {
  const sessions = agent ? node.sessions.filter((s) => s.agentType === agent) : node.sessions;
  return sessions.length > 0 && sessions.every((s) => s.status === 'deleted');
}

export function getLastKnownProjectContext(
  doc: SessionTreeDocument,
  preferredNode?: QuestionNode,
  agent?: AgentType,
): { projectId?: string; environmentId?: string } {
  if (preferredNode) {
    for (let i = preferredNode.sessions.length - 1; i >= 0; i -= 1) {
      const s = preferredNode.sessions[i];
      if (s?.projectId && (!agent || s.agentType === agent)) {
        return { projectId: s.projectId, environmentId: s.environmentId };
      }
    }
  }
  for (const node of Object.values(doc.nodes)) {
    for (let i = node.sessions.length - 1; i >= 0; i -= 1) {
      const s = node.sessions[i];
      if (s?.projectId && (!agent || s.agentType === agent)) {
        return { projectId: s.projectId, environmentId: s.environmentId };
      }
    }
  }
  return {};
}

export function findNodeBySessionId(
  doc: SessionTreeDocument,
  sessionId: string,
  includeDeleted = false,
  agent?: AgentType,
): QuestionNode | null {
  const trimmed = sessionId.trim();
  if (!trimmed) return null;

  let bestNode: QuestionNode | null = null;
  let bestBoundAt = '';

  for (const node of Object.values(doc.nodes)) {
    const current = getCurrentSession(node);
    for (const s of node.sessions) {
      if (!includeDeleted && s !== current) continue;
      if (s.sessionId === trimmed && (!agent || s.agentType === agent)) {
        if (!bestNode || s.boundAt >= bestBoundAt) {
          bestNode = node;
          bestBoundAt = s.boundAt;
        }
      }
    }
  }
  return bestNode;
}

/**
 * Resolves a node either by explicit nodeRef (node id or displayCode like "1.2" / "[1.2]")
 * or by falling back to currentSessionId lookup.
 */
export function resolveNodeRef(
  doc: SessionTreeDocument,
  nodeRef?: string,
  currentSessionId?: string,
  agent?: AgentType,
): QuestionNode | null {
  if (nodeRef && nodeRef.trim().length > 0) {
    const raw = nodeRef.trim();
    const direct = doc.nodes[raw];
    if (direct) return direct;

    const norm = normalizeDisplayCode(raw);
    for (const node of Object.values(doc.nodes)) {
      if (node.displayCode === norm || node.id === norm) {
        return node;
      }
    }
    return null;
  }

  if (currentSessionId && currentSessionId.trim().length > 0) {
    return findNodeBySessionId(doc, currentSessionId, false, agent);
  }

  return null;
}

/**
 * Returns ancestors from root down to immediate parent (excluding targetNode itself).
 */
export function getAncestorChain(doc: SessionTreeDocument, nodeId: string): QuestionNode[] {
  const chain: QuestionNode[] = [];
  const visited = new Set<string>();
  let curr = doc.nodes[nodeId];
  while (curr && curr.parentId) {
    if (visited.has(curr.parentId)) break;
    visited.add(curr.parentId);
    const parent = doc.nodes[curr.parentId];
    if (!parent) break;
    chain.unshift(parent);
    curr = parent;
  }
  return chain;
}

export interface RenumberedNodeInfo {
  nodeId: string;
  oldCode: string;
  newCode: string;
}

/**
 * Normalizes all root and descendant displayCodes into continuous, gap-free outline codes
 * (`1`, `1.1`, `1.2`, `1.2.1`, ...) matching their current order in `rootIds` / `childIds`,
 * and resets `nextRootSeq` / `nextChildSeq` to `length + 1`.
 */
export function renumberTreeDisplayCodes(
  doc: SessionTreeDocument,
  now = new Date().toISOString(),
): { doc: SessionTreeDocument; renumberedNodes: RenumberedNodeInfo[] } {
  const nextNodes: Record<string, QuestionNode> = { ...doc.nodes };
  const renumberedNodes: RenumberedNodeInfo[] = [];
  let mutated = false;

  function visit(nodeId: string, expectedCode: string): void {
    const node = nextNodes[nodeId];
    if (!node) return;

    const validChildIds = node.childIds.filter((cid) => Boolean(nextNodes[cid]));
    const expectedNextChildSeq = validChildIds.length + 1;
    const codeChanged = node.displayCode !== expectedCode;
    const seqChanged = node.nextChildSeq !== expectedNextChildSeq;
    const childrenFiltered = validChildIds.length !== node.childIds.length;

    if (codeChanged) {
      renumberedNodes.push({
        nodeId: node.id,
        oldCode: node.displayCode,
        newCode: expectedCode,
      });
    }

    if (codeChanged || seqChanged || childrenFiltered) {
      mutated = true;
      nextNodes[nodeId] = {
        ...node,
        displayCode: expectedCode,
        childIds: validChildIds,
        nextChildSeq: expectedNextChildSeq,
        updatedAt: codeChanged ? now : node.updatedAt,
      };
    }

    for (let i = 0; i < validChildIds.length; i += 1) {
      visit(validChildIds[i]!, `${expectedCode}.${i + 1}`);
    }
  }

  const validRootIds = doc.rootIds.filter((rid) => Boolean(nextNodes[rid]));
  for (let i = 0; i < validRootIds.length; i += 1) {
    visit(validRootIds[i]!, String(i + 1));
  }

  const expectedNextRootSeq = validRootIds.length + 1;
  if (
    !mutated &&
    doc.nextRootSeq === expectedNextRootSeq &&
    validRootIds.length === doc.rootIds.length
  ) {
    return { doc, renumberedNodes: [] };
  }

  return {
    doc: {
      ...doc,
      rootIds: validRootIds,
      nextRootSeq: expectedNextRootSeq,
      nodes: nextNodes,
      updatedAt: now,
    },
    renumberedNodes,
  };
}

export interface AddRootNodeInput {
  title: string;
  question: string;
  contextSummary?: string;
  tags?: string[];
  session?: SessionBinding;
  now?: string;
}

export function addRootNode(
  doc: SessionTreeDocument,
  input: AddRootNodeInput,
): { doc: SessionTreeDocument; node: QuestionNode; renumberedNodes: RenumberedNodeInfo[] } {
  const now = input.now ?? new Date().toISOString();
  if (input.session && findNodeBySessionId(doc, input.session.sessionId, true, input.session.agentType)) {
    throw new Error('该对话已关联问题节点，不能重复绑定。');
  }
  const normalized = renumberTreeDisplayCodes(doc, now);
  const baseDoc = normalized.doc;

  const rootSeq = baseDoc.rootIds.length + 1;
  const displayCode = String(rootSeq);
  const id = generateNodeId();
  const nextRevision = doc.revision + 1;

  const node: QuestionNode = {
    id,
    displayCode,
    nextChildSeq: 1,
    title: input.title.trim(),
    question: input.question.trim(),
    parentId: null,
    childIds: [],
    status: 'active',
    contextSummary: (input.contextSummary ?? '').trim(),
    conclusionSummary: '',
    notes: [],
    references: [],
    sessions: input.session ? [input.session] : [],
    lastChangedRevision: nextRevision,
    tags: input.tags ?? [],
    createdAt: now,
    updatedAt: now,
  };

  const nextDoc: SessionTreeDocument = {
    ...baseDoc,
    nextRootSeq: rootSeq + 1,
    revision: nextRevision,
    rootIds: [...baseDoc.rootIds, id],
    nodes: {
      ...baseDoc.nodes,
      [id]: node,
    },
    updatedAt: now,
  };

  return { doc: nextDoc, node, renumberedNodes: normalized.renumberedNodes };
}

export interface BranchChildNodeInput {
  parentId: string;
  title: string;
  question: string;
  contextSummary: string;
  tags?: string[];
  session?: SessionBinding;
  now?: string;
}

export function branchChildNode(
  doc: SessionTreeDocument,
  input: BranchChildNodeInput,
): {
  doc: SessionTreeDocument;
  node: QuestionNode;
  parent: QuestionNode;
  renumberedNodes: RenumberedNodeInfo[];
} {
  const now = input.now ?? new Date().toISOString();
  if (input.session && findNodeBySessionId(doc, input.session.sessionId, true, input.session.agentType)) {
    throw new Error('该对话已关联问题节点，不能重复绑定。');
  }
  const normalized = renumberTreeDisplayCodes(doc, now);
  const baseDoc = normalized.doc;

  const parent = baseDoc.nodes[input.parentId];
  if (!parent) {
    throw new Error(`Parent node "${input.parentId}" does not exist in tree.`);
  }

  const childSeq = parent.childIds.length + 1;
  const displayCode = `${parent.displayCode}.${childSeq}`;
  const id = generateNodeId();
  const nextRevision = doc.revision + 1;

  const childNode: QuestionNode = {
    id,
    displayCode,
    nextChildSeq: 1,
    title: input.title.trim(),
    question: input.question.trim(),
    parentId: parent.id,
    childIds: [],
    status: 'active',
    contextSummary: input.contextSummary.trim(),
    conclusionSummary: '',
    notes: [],
    references: [],
    sessions: input.session ? [input.session] : [],
    lastChangedRevision: nextRevision,
    tags: input.tags ?? [],
    createdAt: now,
    updatedAt: now,
  };

  const updatedParent: QuestionNode = {
    ...parent,
    nextChildSeq: childSeq + 1,
    childIds: [...parent.childIds, id],
    updatedAt: now,
  };

  const nextDoc: SessionTreeDocument = {
    ...baseDoc,
    revision: nextRevision,
    nodes: {
      ...baseDoc.nodes,
      [parent.id]: updatedParent,
      [id]: childNode,
    },
    updatedAt: now,
  };

  return {
    doc: nextDoc,
    node: childNode,
    parent: updatedParent,
    renumberedNodes: normalized.renumberedNodes,
  };
}

export interface BindSessionInput {
  nodeId: string;
  binding: Omit<SessionBinding, 'boundAt' | 'role' | 'status'> & {
    role?: SessionRole;
    boundAt?: string;
    status?: SessionBinding['status'];
  };
  now?: string;
}

export function bindSessionToNode(
  doc: SessionTreeDocument,
  input: BindSessionInput,
): { doc: SessionTreeDocument; node: QuestionNode } {
  const target = doc.nodes[input.nodeId];
  if (!target) {
    throw new Error(`Node "${input.nodeId}" does not exist in tree.`);
  }

  const now = input.now ?? new Date().toISOString();
  const key = sessionKey(input.binding);
  const owner = findNodeBySessionId(doc, input.binding.sessionId, true, input.binding.agentType);
  if (owner && owner.id !== target.id) throw new Error('该对话已关联其他节点。');
  const previous = target.sessions.find((s) => sessionKey(s) === key);
  const fullBinding: SessionBinding = {
    ...previous,
    ...input.binding,
    role: input.binding.role ?? previous?.role ?? (target.sessions.length ? 'continuation' : 'primary'),
    status: input.binding.status ?? 'active',
    boundAt: input.binding.boundAt ?? previous?.boundAt ?? now,
  };
  if (isSessionActive(fullBinding)) delete fullBinding.deletedAt;
  const sessions = target.sessions.map((s): SessionBinding => {
    if (s === previous) return fullBinding;
    return isSessionActive(fullBinding) && isSessionActive(s) ? { ...s, status: 'historical' } : s;
  });
  if (!previous) sessions.push(fullBinding);

  const nextRevision = doc.revision + 1;
  const updatedNode: QuestionNode = {
    ...target,
    sessions,
    updatedAt: now,
  };

  return {
    doc: {
      ...doc,
      revision: nextRevision,
      nodes: {
        ...doc.nodes,
        [target.id]: updatedNode,
      },
      updatedAt: now,
    },
    node: updatedNode,
  };
}

export interface ResolveNodeInput {
  nodeId: string;
  status: 'resolved' | 'parked';
  conclusionSummary: string;
  references?: NodeArtifactRef[];
  appendNotes?: string[];
  now?: string;
}

export function resolveOrParkNode(
  doc: SessionTreeDocument,
  input: ResolveNodeInput,
): { doc: SessionTreeDocument; node: QuestionNode; parent: QuestionNode | null } {
  const target = doc.nodes[input.nodeId];
  if (!target) {
    throw new Error(`Node "${input.nodeId}" does not exist in tree.`);
  }

  const now = input.now ?? new Date().toISOString();
  const nextRevision = doc.revision + 1;

  const mergedRefs = mergeReferences(target.references, input.references ?? []);
  const mergedNotes = [...target.notes, ...(input.appendNotes ?? []).map((n) => n.trim()).filter(Boolean)];

  const updatedNode: QuestionNode = {
    ...target,
    status: input.status,
    conclusionSummary: input.conclusionSummary.trim(),
    references: mergedRefs,
    notes: mergedNotes,
    lastChangedRevision: nextRevision,
    updatedAt: now,
    resolvedAt: input.status === 'resolved' ? now : target.resolvedAt,
  };

  const parent = target.parentId ? (doc.nodes[target.parentId] ?? null) : null;

  return {
    doc: {
      ...doc,
      revision: nextRevision,
      nodes: {
        ...doc.nodes,
        [target.id]: updatedNode,
      },
      updatedAt: now,
    },
    node: updatedNode,
    parent,
  };
}

export interface UpdateNodeInput {
  nodeId: string;
  title?: string;
  question?: string;
  status?: NodeStatus;
  contextSummary?: string;
  conclusionSummary?: string;
  appendNotes?: string[];
  references?: NodeArtifactRef[];
  tags?: string[];
  now?: string;
}

export function updateNode(
  doc: SessionTreeDocument,
  input: UpdateNodeInput,
): { doc: SessionTreeDocument; node: QuestionNode } {
  const target = doc.nodes[input.nodeId];
  if (!target) {
    throw new Error(`Node "${input.nodeId}" does not exist in tree.`);
  }

  const now = input.now ?? new Date().toISOString();
  const nextRevision = doc.revision + 1;

  const conclusionChanged =
    input.conclusionSummary !== undefined &&
    input.conclusionSummary.trim() !== target.conclusionSummary;
  const statusChanged = input.status !== undefined && input.status !== target.status;

  const updatedNode: QuestionNode = {
    ...target,
    title: input.title !== undefined ? input.title.trim() : target.title,
    question: input.question !== undefined ? input.question.trim() : target.question,
    status: input.status ?? target.status,
    contextSummary:
      input.contextSummary !== undefined ? input.contextSummary.trim() : target.contextSummary,
    conclusionSummary:
      input.conclusionSummary !== undefined
        ? input.conclusionSummary.trim()
        : target.conclusionSummary,
    notes: [
      ...target.notes,
      ...(input.appendNotes ?? []).map((n) => n.trim()).filter(Boolean),
    ],
    references: mergeReferences(target.references, input.references ?? []),
    tags: input.tags ?? target.tags,
    lastChangedRevision:
      conclusionChanged || statusChanged ? nextRevision : target.lastChangedRevision,
    updatedAt: now,
    resolvedAt:
      input.status === 'resolved' && !target.resolvedAt ? now : target.resolvedAt,
  };

  return {
    doc: {
      ...doc,
      revision: nextRevision,
      nodes: {
        ...doc.nodes,
        [target.id]: updatedNode,
      },
      updatedAt: now,
    },
    node: updatedNode,
  };
}

/**
 * Returns direct child nodes whose conclusions/status changed since the parent last consumed them.
 */
export function collectUnsyncedChildConclusions(
  doc: SessionTreeDocument,
  parentNodeId: string,
  agent?: AgentType,
): QuestionNode[] {
  const parent = doc.nodes[parentNodeId];
  if (!parent) return [];

  const binding = getCurrentSession(parent);
  if (agent && binding && binding.agentType !== agent) return [];
  const unsynced: QuestionNode[] = [];
  for (const childId of parent.childIds) {
    const child = doc.nodes[childId];
    if (!child) continue;
    const hasConclusion =
      child.conclusionSummary.trim().length > 0 ||
      child.status === 'resolved' ||
      child.status === 'parked';
    const syncedRev = child.lastSyncedToParentSession === (binding && sessionKey(binding))
      ? child.lastSyncedToParentRevision ?? 0 : 0;
    if (hasConclusion && child.lastChangedRevision > syncedRev) {
      unsynced.push(child);
    }
  }
  return unsynced;
}

export function markChildrenSyncedToParent(
  doc: SessionTreeDocument,
  childIds: string[],
  now = new Date().toISOString(),
  agent?: AgentType,
): SessionTreeDocument {
  if (childIds.length === 0) return doc;
  const nextNodes = { ...doc.nodes };
  let mutated = false;

  for (const id of childIds) {
    const child = nextNodes[id];
    if (!child) continue;
    const parent = child.parentId && doc.nodes[child.parentId];
    const binding = parent ? getCurrentSession(parent) : undefined;
    if (agent && binding && agent !== binding.agentType) continue;
    const key = binding && sessionKey(binding);
    if (child.lastSyncedToParentSession === key && child.lastSyncedToParentRevision === child.lastChangedRevision) continue;
    nextNodes[id] = {
      ...child,
      lastSyncedToParentSession: key,
      lastSyncedToParentRevision: child.lastChangedRevision,
    };
    mutated = true;
  }

  if (!mutated) return doc;
  return {
    ...doc,
    nodes: nextNodes,
    updatedAt: now,
  };
}

export interface TreeStats {
  total: number;
  active: number;
  resolved: number;
  parked: number;
}

export function computeTreeStats(doc: SessionTreeDocument): TreeStats {
  const stats: TreeStats = { total: 0, active: 0, resolved: 0, parked: 0 };
  for (const node of Object.values(doc.nodes)) {
    stats.total += 1;
    stats[node.status] += 1;
  }
  return stats;
}

/**
 * Marks any active SessionBindings matching `deletedSessionIds` as `status: 'deleted'`,
 * clearing their dead `openUri` while keeping the question node, context, conclusion,
 * and projectId intact.
 */
export function markSessionsDeleted(
  doc: SessionTreeDocument,
  deletedSessionIds: Iterable<string>,
  now = new Date().toISOString(),
  agent?: AgentType,
): { doc: SessionTreeDocument; affectedNodeIds: string[]; detachedCount: number } {
  const deletedSet = new Set(
    Array.from(deletedSessionIds)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (deletedSet.size === 0) {
    return { doc, affectedNodeIds: [], detachedCount: 0 };
  }

  const nextNodes: Record<string, QuestionNode> = { ...doc.nodes };
  const affectedNodeIds: string[] = [];
  let detachedCount = 0;

  for (const [nodeId, node] of Object.entries(doc.nodes)) {
    let nodeMutated = false;
    const nextSessions = node.sessions.map((s) => {
      if (s.status !== 'deleted' && (!agent || s.agentType === agent) && deletedSet.has(s.sessionId)) {
        nodeMutated = true;
        detachedCount += 1;
        return {
          ...s,
          status: 'deleted' as const,
          openUri: undefined,
          deletedAt: now,
        };
      }
      return s;
    });

    if (nodeMutated) {
      affectedNodeIds.push(nodeId);
      nextNodes[nodeId] = {
        ...node,
        sessions: nextSessions,
        updatedAt: now,
      };
    }
  }

  if (detachedCount === 0) {
    return { doc, affectedNodeIds: [], detachedCount: 0 };
  }

  return {
    doc: {
      ...doc,
      revision: doc.revision + 1,
      nodes: nextNodes,
      updatedAt: now,
    },
    affectedNodeIds,
    detachedCount,
  };
}

export interface DeleteNodeInput {
  nodeId: string;
  now?: string;
}

/**
 * Deletes a node (and any of its descendants) from the tree and sequentially
 * renumbers remaining siblings/descendants so outline codes stay continuous (no gaps).
 */
export function deleteNode(
  doc: SessionTreeDocument,
  input: DeleteNodeInput,
): {
  doc: SessionTreeDocument;
  deletedNodeIds: string[];
  renumberedNodes: RenumberedNodeInfo[];
} {
  const target = doc.nodes[input.nodeId];
  if (!target) {
    throw new Error(`Node "${input.nodeId}" does not exist in tree.`);
  }

  const now = input.now ?? new Date().toISOString();
  const toDelete = new Set<string>();

  function collectSubtree(id: string): void {
    if (toDelete.has(id)) return;
    toDelete.add(id);
    const n = doc.nodes[id];
    if (!n) return;
    for (const childId of n.childIds) {
      collectSubtree(childId);
    }
  }
  collectSubtree(target.id);

  const nextNodes: Record<string, QuestionNode> = {};
  for (const [id, n] of Object.entries(doc.nodes)) {
    if (!toDelete.has(id)) {
      nextNodes[id] = n;
    }
  }

  let nextRootIds = doc.rootIds;
  if (target.parentId && nextNodes[target.parentId]) {
    const parent = nextNodes[target.parentId]!;
    nextNodes[parent.id] = {
      ...parent,
      childIds: parent.childIds.filter((cid) => !toDelete.has(cid)),
      updatedAt: now,
    };
  } else {
    nextRootIds = doc.rootIds.filter((rid) => !toDelete.has(rid));
  }

  const intermediate: SessionTreeDocument = {
    ...doc,
    rootIds: nextRootIds,
    nodes: nextNodes,
    updatedAt: now,
  };

  const renumbered = renumberTreeDisplayCodes(intermediate, now);

  return {
    doc: {
      ...renumbered.doc,
      revision: doc.revision + 1,
      updatedAt: now,
    },
    deletedNodeIds: Array.from(toDelete),
    renumberedNodes: renumbered.renumberedNodes,
  };
}

function mergeReferences(
  existing: NodeArtifactRef[],
  incoming: NodeArtifactRef[],
): NodeArtifactRef[] {
  if (incoming.length === 0) return existing;
  const byPath = new Map<string, NodeArtifactRef>();
  for (const ref of existing) {
    byPath.set(ref.path, ref);
  }
  for (const ref of incoming) {
    const normPath = ref.path.trim();
    if (!normPath) continue;
    const prev = byPath.get(normPath);
    byPath.set(normPath, {
      path: normPath,
      label: ref.label?.trim() || prev?.label,
    });
  }
  return Array.from(byPath.values());
}
