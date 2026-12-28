# SessionTree Research Discussion Guidelines

When working in a workspace that uses SessionTree (`.session-tree/tree.json` exists or the user invokes `/tree`, `/subq`, `/back`):

1. **Always pass explicit session & workspace context to `st_*` tools**:
   - Pass `workspacePath` from `<user_information>` `Active Workspaces`.
   - Pass `currentSessionId` from `<user_information>` `Conversation ID`.

2. **Auto-sync Native UI Forked Conversations (`<fork_notice>`)**:
   - When a conversation turn includes a system `<fork_notice>` (`This conversation was branched from a previous conversation (ID: <parentConvId>)`) and `.session-tree/tree.json` exists in the active workspace:
     - Check if the current `Conversation ID` (`<childConvId>`) is already in the tree via `st_get_tree`.
     - If `<childConvId>` is **not** yet bound in the tree:
       - Only register when the exact parent ID is the node's current Antigravity binding. Skip historical, deleted or unknown parent conversations. Never infer a binding from an unbound root. If the child is already linked in history, leave it there.
       - Call `st_branch_subquestion` once with these arguments.
         - `workspacePath`: active workspace path
         - `currentSessionId`: `<parentConvId>`
         - `existingChildSessionId`: `<childConvId>`
         - `spawnSession`: `false`
         - `title`, `question`: concisely distilled from the user's new question in this forked branch.
       - Briefly note in one line (e.g. `🌿 已自动将本次 Fork 对话同步至问题树节点 [1.x]`) before answering the user's question.

3. **Gentle subquestion branching suggestion**:
   - During a research discussion bound to a SessionTree node, if a tangential sub-problem or technical lemma pulls the conversation away from the current node's main goal for several turns, you may add a one-line suggestion at the end of your reply:
     `💡 如果需要单独深挖这个子问题而不冲淡当前主线，可以使用 /subq <建议子问题标题>（或直接点击界面 Fork 分叉对话）将其拆为独立子节点。`
   - Never spawn a brand-new conversation (`spawnSession: true`) unprompted; only auto-register when the user already clicked native Fork (`<fork_notice>`).

4. **Clickable links**:
   - Whenever referencing a SessionTree node that has an Antigravity `conversation://<id>` URI, preserve the clickable markdown link `[label](conversation://<id>)` in your response so the user can switch conversations with one click.
