import { z } from 'zod';

export const SESSION_TREE_DIR = '.session-tree';
export const TREE_JSON_FILENAME = 'tree.json';
export const TREE_MD_FILENAME = 'TREE.md';
export const SCHEMA_VERSION = 1 as const;

export const NodeStatusSchema = z.enum(['active', 'resolved', 'parked']);
export type NodeStatus = z.infer<typeof NodeStatusSchema>;

export const AgentTypeSchema = z.enum([
  'antigravity',
  'claude-code',
  'codex',
  'gemini-cli',
  'cursor',
  'manual',
]);
export type AgentType = z.infer<typeof AgentTypeSchema>;

export const SessionRoleSchema = z.enum(['primary', 'continuation']);
export type SessionRole = z.infer<typeof SessionRoleSchema>;

export const SessionBindingStatusSchema = z.enum(['active', 'historical', 'deleted']);
export type SessionBindingStatus = z.infer<typeof SessionBindingStatusSchema>;

export const SessionBindingSchema = z.object({
  agentType: AgentTypeSchema,
  sessionId: z.string().min(1),
  projectId: z.string().optional(),
  environmentId: z.string().optional(),
  openUri: z.string().optional(),
  role: SessionRoleSchema.default('primary'),
  status: SessionBindingStatusSchema.default('active'),
  titleSnapshot: z.string().optional(),
  boundAt: z.string(),
  deletedAt: z.string().optional(),
});
export type SessionBinding = z.infer<typeof SessionBindingSchema>;

export const NodeArtifactRefSchema = z.object({
  path: z.string().min(1),
  label: z.string().optional(),
});
export type NodeArtifactRef = z.infer<typeof NodeArtifactRefSchema>;

// v1 used to allow several active bindings, even across agents. Resolve them
// deterministically on read, without rewriting the workspace or reordering history.
export function currentBinding(sessions: SessionBinding[]): SessionBinding | undefined {
  let current: SessionBinding | undefined;
  let newest = -Infinity;
  for (const session of sessions) {
    if ((session.status ?? 'active') !== 'active') continue;
    const date = Date.parse(session.boundAt);
    const timestamp = Number.isFinite(date) ? date : -Infinity;
    if (timestamp >= newest) {
      current = session;
      newest = timestamp;
    }
  }
  return current;
}

export const QuestionNodeSchema = z.object({
  id: z.string().min(1),
  displayCode: z.string().min(1),
  nextChildSeq: z.number().int().min(1).default(1),
  title: z.string().min(1),
  question: z.string().min(1),
  parentId: z.string().nullable(),
  childIds: z.array(z.string()).default([]),
  status: NodeStatusSchema,
  contextSummary: z.string().default(''),
  conclusionSummary: z.string().default(''),
  notes: z.array(z.string()).default([]),
  references: z.array(NodeArtifactRefSchema).default([]),
  sessions: z.array(SessionBindingSchema).default([]).transform((sessions) => {
    const current = currentBinding(sessions);
    for (const s of sessions) {
      if (s !== current && s.status === 'active') s.status = 'historical';
    }
    return sessions;
  }),
  lastChangedRevision: z.number().int().nonnegative().default(0),
  lastSyncedToParentSession: z.string().optional(),
  lastSyncedToParentRevision: z.number().int().nonnegative().optional(),
  // Legacy per-agent acknowledgements are folded into the current parent on read.
  lastSyncedByAgent: z.record(AgentTypeSchema, z.number().int().nonnegative()).optional(),
  tags: z.array(z.string()).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().optional(),
});
export type QuestionNode = z.infer<typeof QuestionNodeSchema>;

export const SessionTreeDocumentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  treeId: z.string().min(1),
  title: z.string().min(1),
  nextRootSeq: z.number().int().min(1).default(1),
  revision: z.number().int().nonnegative(),
  rootIds: z.array(z.string()),
  nodes: z.record(z.string(), QuestionNodeSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
}).transform((doc) => {
  for (const child of Object.values(doc.nodes)) {
    if (child.lastSyncedToParentSession) continue;
    const parent = child.parentId && doc.nodes[child.parentId];
    const binding = parent && currentBinding(parent.sessions);
    if (!binding || (!child.lastSyncedByAgent && child.lastSyncedToParentRevision === undefined)) continue;
    child.lastSyncedToParentSession = sessionKey(binding);
    child.lastSyncedToParentRevision = binding.agentType === 'antigravity'
      ? child.lastSyncedToParentRevision ?? 0 : child.lastSyncedByAgent?.[binding.agentType] ?? 0;
  }
  return doc;
});

export function sessionKey(binding: Pick<SessionBinding, 'agentType' | 'sessionId'>): string {
  return binding.agentType + ':' + binding.sessionId;
}

export type SessionTreeDocument = z.infer<typeof SessionTreeDocumentSchema>;
