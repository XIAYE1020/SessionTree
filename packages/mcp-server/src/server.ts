import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AgentTypeSchema, NodeArtifactRefSchema, NodeStatusSchema } from '@session-tree/core';
import type { SessionTreeService } from './service.js';

function formatToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `❌ SessionTree Error: ${message}` }],
  };
}

export function createSessionTreeMcpServer(service: SessionTreeService): McpServer {
  const server = new McpServer({
    name: 'session-tree',
    version: '0.2.0',
  });

  server.registerTool(
    'st_create_root',
    {
      title: 'Create Root Research Question',
      description:
        'Initialize .session-tree/tree.json (if absent) and create a root research question node (e.g. [1]), optionally binding the current conversation.',
      inputSchema: {
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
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
        currentSessionId: z
          .string()
          .optional()
          .describe(
            'Current conversation ID (from <user_information> Conversation ID) to bind to this root node.',
          ),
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
      description:
        'Create a child subquestion node under the current (or specified) parent node, distill parent context into it, spawn an independent child conversation, and return a clickable conversation:// jump link.',
      inputSchema: {
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
        parentNodeRef: z
          .string()
          .optional()
          .describe(
            'Parent node display code (e.g. "1" or "1.2") or node ID. Omit to infer from currentSessionId.',
          ),
        currentSessionId: z
          .string()
          .optional()
          .describe(
            'Parent conversation ID (from <user_information> Conversation ID, or parent ID from <fork_notice> when syncing a native UI-forked conversation).',
          ),
        existingChildSessionId: z
          .string()
          .optional()
          .describe(
            'Optional: when the user already forked/opened a new conversation via Antigravity native UI (e.g. <fork_notice> is present), pass the current forked Conversation ID here to attach THIS conversation directly as the new child node without spawning another chat.',
          ),
        title: z
          .string()
          .describe('Short title of the subquestion (shown in tree and conversation title).'),
        question: z
          .string()
          .describe('Clear, self-contained formulation of what the subquestion needs to answer.'),
        contextSummary: z
          .string()
          .describe(
            'Distilled background from the parent discussion: relevant definitions, notation, assumptions, constraints, and why this subquestion matters to the parent.',
          ),
        tags: z.array(z.string()).optional().describe('Optional topic tags.'),
        spawnSession: z
          .boolean()
          .optional()
          .describe('Whether to automatically create a new conversation (default: true).'),
        autoSendPrompt: z
          .boolean()
          .optional()
          .describe(
            'Whether to send the structured parent-context briefing as the initial prompt in the new conversation (default: true).',
          ),
        model: z
          .string()
          .optional()
          .describe('Optional model tier alias (e.g. "pro", "flash") for the child conversation.'),
      },
    },
    async (args) => {
      try {
        const res = await service.branchSubquestion(args);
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
    'st_resolve_node',
    {
      title: 'Resolve or Park Question Node & Return to Parent',
      description:
        'Record the distilled conclusion (or parking reason) onto the current/specified question node, update TREE.md, and return a clickable link back to the parent conversation.',
      inputSchema: {
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
        nodeRef: z
          .string()
          .optional()
          .describe(
            'Target node display code (e.g. "1.1") or node ID. Omit to infer from currentSessionId.',
          ),
        currentSessionId: z
          .string()
          .optional()
          .describe('Current conversation ID (from <user_information> Conversation ID).'),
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
        archiveSession: z
          .boolean()
          .optional()
          .describe('Whether to archive the completed sub-conversation in the sidebar (default: false).'),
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
      description:
        'Read the current research question tree with status badges, clickable conversation:// jump links, and current-session highlight.',
      inputSchema: {
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
        currentSessionId: z
          .string()
          .optional()
          .describe('Current conversation ID to highlight active node and sync new child conclusions.'),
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
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
        nodeRef: z
          .string()
          .optional()
          .describe('Target node display code (e.g. "1.2") or ID. Omit to infer from currentSessionId.'),
        currentSessionId: z
          .string()
          .optional()
          .describe('Current conversation ID.'),
        markChildrenSynced: z
          .boolean()
          .optional()
          .describe('Mark child conclusions as consumed by this node (default: true).'),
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
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
        nodeRef: z
          .string()
          .describe('Target node display code (e.g. "1" or "1.2") or node ID.'),
        sessionId: z
          .string()
          .describe('Conversation/session ID to bind (from <user_information> Conversation ID).'),
        agentType: AgentTypeSchema.optional().describe('Client agent type (defaults to antigravity).'),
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
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
        nodeRef: z
          .string()
          .optional()
          .describe('Target node display code (e.g. "1.2") or ID. Omit to infer from currentSessionId.'),
        currentSessionId: z
          .string()
          .optional()
          .describe('Current conversation ID.'),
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
        workspacePath: z
          .string()
          .describe('Absolute path of the active workspace directory.'),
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
