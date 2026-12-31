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

3. **Natural-language triggers (zero command memorization)**:
   - Users do not need to memorize `/tree`, `/subq`, or `/back` (though all slash commands remain 100% supported). When the user expresses an explicit SessionTree action in natural language during the current turn, follow the matching skill (`tree`, `subq`, or `back`):
     - **Branch subquestion**: e.g. "另开一个对话聊…", "单独拆个子问题查一下…", "把这块分叉出去讨论，别冲淡主线" → follow `subq` (`st_branch_subquestion`). Never trigger on quoted text or future mentions like "待会儿再聊 X".
     - **Conclude or park node**: e.g. "结论定下来了，写回问题树并回主问题", "这个问题解决了，记下结论", "这段先搁置吧，先回主线" → follow `back` (`st_resolve_node`). Never trigger on ordinary in-chat summary requests like "总结一下上面的代码".
     - **Inspect / init / note / resume**: e.g. "看看问题树进展到哪了", "把这个课题建棵问题树", "把这几点记到节点笔记里", "接着之前的 1.2 继续" → follow `tree` (`st_get_tree` / `st_create_root` / `st_update_node` / `st_bind_session`).

4. **Gentle subquestion branching suggestion**:
   - During a research discussion bound to a SessionTree node, if a tangential sub-problem or technical lemma pulls the conversation away from the current node's main goal for several turns, you may add a one-line suggestion at the end of your reply:
     `💡 如果需要单独深挖这个子问题而不冲淡当前主线，可以直接说「把这个问题拆成子问题」（或在面板点「分叉子问题」/ 输入 /subq <标题>）。`
   - Never spawn a brand-new conversation (`spawnSession: true`) unprompted; only auto-register when the user already clicked native Fork (`<fork_notice>`).

5. **Clickable links**:
   - Whenever referencing a SessionTree node that has an Antigravity `conversation://<id>` URI, preserve the clickable markdown link `[label](conversation://<id>)` in your response so the user can switch conversations with one click.
