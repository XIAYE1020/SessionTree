import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import manifest from '../package.json' with { type: 'json' };
import { AgentTypeSchema, NodeArtifactRefSchema, NodeStatusSchema } from '@session-tree/core';
import { desktopService, type DesktopOptions } from './desktop-service.js';
import type { SessionBinding } from '@session-tree/core';
import type { SessionTreeService, ServiceResult } from './service.js';

function formatToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `❌ SessionTree Error: ${message}` }],
  };
}

export function createSessionTreeMcpServer(service: SessionTreeService, options: DesktopOptions = {}): McpServer {
  const agent = z.enum(['codex', 'antigravity']);
  const targetAgent = agent.optional().describe('Target agent. Defaults to the calling agent.');
  const nodeOnly = z.boolean().optional().describe('Only with explicit consent, use node records if the current discussion is unavailable.');
  const openDesktop = z.boolean().optional().describe('Open the saved conversation. Set false in CLI to return a resume command.');
  async function openResult(runtime: ReturnType<typeof desktopService>, result: ServiceResult) {
    const binding = (result.data.spawnedSession ?? result.data.session) as SessionBinding | undefined;
    if (!binding) return;
    const opened = await runtime.open(binding.sessionId);
    result.data.openResult = opened;
    result.markdown += '\n' + opened.message;
  }
  const codex = service.agentType === 'codex';
  const workspacePath = z.string().refine(isAbsolute, 'Expected an absolute workspace path.')
    .describe('Absolute path of the active workspace directory containing .session-tree.');
  const sessionId = (description: string) => codex
    ? z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/).describe(
        'Actual Codex thread ID from this turn’s hook or CODEX_THREAD_ID / CODEX_SESSION_ID in the current shell. Never guess.',
      )
    : z.string().describe(description);
  const server = new McpServer({
    name: 'session-tree',
    version: manifest.version,
  });

  server.registerTool(
    'st_create_root',
    {
      title: 'Create Root Research Question',
      description:
        'Initialize .session-tree/tree.json (if absent) and create a root research question node (e.g. [1]), optionally binding the current conversation.',
      inputSchema: {
        workspacePath,
        title: z
          .string()
          .describe('Concise title for the root research question (under ~40 chars).'),
        question: z
          .string()
          .describe('Full formulation of the primary research question, scope, and goal.'),
        contextSummary: z
          .string()
          .optional()
          .describe('Initial background, assumptions, or problem setup.'),
        treeTitle: z
          .string()
          .optional()
          .describe('Overall research project title when creating a brand-new tree.'),
        tags: z.array(z.string()).optional().describe('Optional topic tags.'),
        currentSessionId: sessionId('Current conversation ID (from <user_information> Conversation ID) to bind to this root node.').optional(),
      },
    },
    async (args) => {
      try {
        const res = await service.createRoot(args);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_branch_subquestion',
    {
      title: 'Branch Subquestion into Child Conversation',
      description: 'Branch from the selected parent current conversation. Same agent uses native Fork. Cross-agent creates a fresh conversation with a short summary. A failed fork never falls back.',
      inputSchema: {
        workspacePath, targetAgent, nodeOnly, openDesktop,
        parentNodeRef: z
          .string()
          .optional()
          .describe(
            'Parent node display code (e.g. "1" or "1.2") or node ID. Omit to infer from currentSessionId.',
          ),
        currentSessionId: sessionId('Parent conversation ID (from <user_information> or <fork_notice>).').optional(),
        existingChildSessionId: sessionId('Existing child conversation ID.').optional().describe(codex
          ? 'Only for an already opened separate child thread. Never pass the parent ID here.'
          : 'When a native UI fork already exists, pass the new Conversation ID from the fork to attach it without spawning another chat.'),
        title: z
          .string()
          .describe('Short title of the subquestion (shown in tree and conversation title).'),
        question: z
          .string()
          .describe('Clear, self-contained formulation of what the subquestion needs to answer.'),
        contextSummary: z
          .string().optional()
          .describe(
            'Cross-agent only. Supply a summary from the current parent with its currentSessionId. Otherwise let the tool read it.',
          ),
        tags: z.array(z.string()).optional().describe('Optional topic tags.'),
        ...(!codex && {
          spawnSession: z.boolean().optional()
            .describe('Whether to automatically create a new conversation (default: true).'),
          autoSendPrompt: z.boolean().optional()
            .describe('Send the question in the fork, or the question plus context in a fresh conversation (default: true).'),
          model: z.string().optional()
            .describe('Optional model tier for a fresh conversation. Native forks inherit the parent model.'),
        }),
      },
    },
    async (args) => {
      try {
        const host = args.targetAgent ?? (codex ? 'codex' : 'antigravity');
        if (args.existingChildSessionId && host !== service.agentType) throw new Error('请在原生分支所属客户端登记。');
        const runtime = desktopService(host, args.workspacePath, options);
        const res = await runtime.service.branchSubquestion({
          ...args, callerAgent: service.agentType, requireSession: !('spawnSession' in args && args.spawnSession === false),
        });
        if (!args.existingChildSessionId && args.openDesktop !== false) await openResult(runtime, res);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_manage_session',
    {
      title: 'Open, Restore or Switch Conversation',
      description: 'Open the current or a historical conversation without changing bindings. Restore explicitly makes a historical conversation current. Switch starts a new conversation on the same node in the target agent.',
      inputSchema: {
        workspacePath, nodeRef: z.string().min(1), targetAgent: agent,
        currentSessionId: sessionId('Current source conversation ID when supplying a summary.').optional(),
        action: z.enum(['open', 'restore', 'switch']),
        sessionId: z.string().min(1).optional().describe('Stored historical ID for open or restore.'),
        contextSummary: z.string().optional().describe('Short summary of the current discussion for switching agents.'),
        nodeOnly, openDesktop,
      },
    },
    async args => {
      try {
        const runtime = desktopService(args.targetAgent, args.workspacePath, options);
        const res = await runtime.manage({ ...args, callerAgent: service.agentType });
        if (args.openDesktop !== false) await openResult(runtime, res);
        return { content: [{ type: 'text', text: res.markdown }], structuredContent: res.data };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_resolve_node',
    {
      title: 'Resolve or Park Question Node & Return to Parent',
      description:
        'Record the distilled conclusion (or parking reason) onto the current/specified question node, update TREE.md, and return a clickable link back to the parent conversation.',
      inputSchema: {
        workspacePath,
        nodeRef: z
          .string()
          .optional()
          .describe(
            'Target node display code (e.g. "1.1") or node ID. Omit to infer from currentSessionId.',
          ),
        currentSessionId: sessionId('Current conversation ID (from <user_information> Conversation ID).').optional(),
        status: z
          .enum(['resolved', 'parked'])
          .describe('"resolved" when a conclusion is reached; "parked" when deferring.'),
        conclusionSummary: z
          .string()
          .describe(
            'Concise, self-contained summary of the conclusion, key conditions/evidence, and implication for the parent question (or blocker & restart point if parked).',
          ),
        references: z
          .array(NodeArtifactRefSchema)
          .optional()
          .describe('Workspace-relative paths to notes, proofs, scripts, or plots produced.'),
        appendNotes: z
          .array(z.string())
          .optional()
          .describe('Optional additional bullet notes to preserve on the node.'),
        ...(!codex && {
          archiveSession: z.boolean().optional()
            .describe('Whether to archive the completed sub-conversation in the sidebar (default: false).'),
        }),
      },
    },
    async (args) => {
      try {
        const res = await service.resolveNode(args);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_get_tree',
    {
      title: 'View Research Question Tree',
      description: 'Read the research question tree with status badges, current conversation navigation and current-session highlight.',
      inputSchema: {
        workspacePath,
        currentSessionId: sessionId('Current conversation ID to highlight active node and sync new child conclusions.').optional(),
        rootNodeRef: z
          .string()
          .optional()
          .describe('Optional node code/ID to render only a specific subtree.'),
        detailed: z
          .boolean()
          .optional()
          .describe('Include full per-node archival cards in output (default: false).'),
      },
    },
    async (args) => {
      try {
        const res = await service.getTree(args);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_get_node_context',
    {
      title: 'Get Node Full Context & Replay Prompt',
      description:
        'Retrieve full context, ancestor chain, child conclusions, and a universal Context Replay prompt for a question node.',
      inputSchema: {
        workspacePath,
        nodeRef: z
          .string()
          .optional()
          .describe('Target node display code (e.g. "1.2") or ID. Omit to infer from currentSessionId.'),
        currentSessionId: sessionId('Current conversation ID.').optional(),
        markChildrenSynced: z
          .boolean()
          .optional()
          .describe('Acknowledge conclusions only if currentSessionId is the current conversation (default: true).'),
      },
    },
    async (args) => {
      try {
        const res = await service.getNodeContext(args);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_bind_session',
    {
      title: 'Bind Conversation to Question Node',
      description:
        'Associate the current conversation with an existing node in the research question tree (for mid-discussion tree adoption or cross-agent continuation).',
      inputSchema: {
        workspacePath,
        nodeRef: z
          .string()
          .describe('Target node display code (e.g. "1" or "1.2") or node ID.'),
        sessionId: sessionId('Conversation/session ID to bind (from <user_information> Conversation ID).'),
        agentType: (codex ? z.literal('codex') : AgentTypeSchema).optional()
          .describe(`Client agent type (defaults to ${service.agentType}).`),
        role: z
          .enum(['primary', 'continuation'])
          .optional()
          .describe('Session role on this node.'),
      },
    },
    async (args) => {
      try {
        const res = await service.bindSession(args);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_update_node',
    {
      title: 'Update Question Node Metadata or Notes',
      description:
        'Update a node title, question formulation, status (including reopening to "active"), context/conclusion summary, progress notes, or artifact file references.',
      inputSchema: {
        workspacePath,
        nodeRef: z
          .string()
          .optional()
          .describe('Target node display code (e.g. "1.2") or ID. Omit to infer from currentSessionId.'),
        currentSessionId: sessionId('Current conversation ID.').optional(),
        title: z.string().optional(),
        question: z.string().optional(),
        status: NodeStatusSchema.optional(),
        contextSummary: z.string().optional(),
        conclusionSummary: z.string().optional(),
        appendNotes: z.array(z.string()).optional(),
        references: z.array(NodeArtifactRefSchema).optional(),
        tags: z.array(z.string()).optional(),
      },
    },
    async (args) => {
      try {
        const res = await service.updateNodeDetails(args);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  server.registerTool(
    'st_delete_node',
    {
      title: 'Delete Question Node from Tree',
      description:
        'Manually remove a question node (and any of its subquestions) from .session-tree/tree.json when the user explicitly requests deleting a node.',
      inputSchema: {
        workspacePath,
        nodeRef: z
          .string()
          .describe('Target node display code (e.g. "1.2") or node ID to remove.'),
      },
    },
    async (args) => {
      try {
        const res = await service.deleteTreeNode(args);
        return {
          content: [{ type: 'text', text: res.markdown }],
          structuredContent: res.data,
        };
      } catch (err) {
        return formatToolError(err);
      }
    },
  );

  return server;
}
