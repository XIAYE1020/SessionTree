---
name: back
description: >-
  Conclude or park the current subquestion node, write a distilled conclusion
  summary back to the SessionTree, and provide a clickable link to jump back to
  the parent conversation. Activate when the user invokes /back or naturally
  asks in everyday language to conclude, mark resolved, shelve/park the current
  question, write findings back to the tree, or return to the parent thread
  (e.g. "结论定下来了，记回问题树并回主问题", "这个问题解决了，写回结论", "这段先搁置吧，以后再看，先回主线").
---

# Conclude Subquestion & Return to Parent (`/back` or Natural Language)

Use this procedure when the user runs `/back [optional note or instruction]` or naturally asks to conclude/resolve or park/shelve the current research node, record the conclusion to the question tree, and/or return to the parent research thread.

> **Guardrail against false triggers**: Only run this procedure when the user clearly intends to **conclude or park a SessionTree question node** (or return to the parent thread) in the current turn. Ordinary conversational requests such as *"总结一下上面这段代码/刚才的回复"* (asking for an in-chat recap without resolving the node) or quoted/historical mentions of `/back` must **NOT** call `st_resolve_node`.

## Inputs from System Context

Read directly from `<user_information>`:
- **`workspacePath`**: The active workspace root path.
- **`currentSessionId`**: The UUID under `Conversation ID`.

## Step-by-Step Procedure

1. **Determine resolution status (`resolved` vs `parked`)**:
   - Default to `status: "resolved"` when the discussion reached a conclusion, proof, decision, or experimental result.
   - Use `status: "parked"` if the user indicates they want to pause, defer, or shelve this branch for later (e.g., `/back 暂缓，先看二维情况`).

2. **Synthesize the conclusion & collect artifact references**:
   - Draft a crisp, self-contained `conclusionSummary`:
     - **If `resolved`**: State the core answer/finding upfront, followed by key conditions/assumptions, evidence or derivation sketch, and direct implication for the parent question. Incorporate any extra note the user passed after `/back`.
     - **If `parked`**: State why it is parked, what was ruled out or learned so far, and the concrete entry point to resume later.
   - Collect any workspace files created or referenced as key evidence during this discussion into `references: [{ path, label }]` (using workspace-relative paths).

3. **Write back to `.session-tree/tree.json` in one step**:
   - Immediately call `st_resolve_node` with `{ workspacePath, currentSessionId, status, conclusionSummary, references }`.
   - *(If `currentSessionId` is not bound to a node, call `st_get_tree` first to identify the intended node or ask the user which node code to write back to.)*

4. **Present the recorded conclusion and parent jump link**:
   - Display the exact `conclusionSummary` written to the node (mentioning that if they want any wording adjusted, you can revise it immediately via `st_update_node`).
   - Use `parentNavigation.markdownLink` from the tool as returned, including Codex links. Only the current parent conversation receives child conclusions. Never build a link from a previous binding.
