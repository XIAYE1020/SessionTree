---
name: back
description: >-
  Conclude or park the current subquestion node, write a distilled conclusion
  summary back to the SessionTree, and provide a clickable link to jump back to
  the parent conversation. Activate when the user invokes /back or asks to wrap
  up a subquestion, record its conclusion, or return to the parent question.
---

# Conclude Subquestion & Return to Parent (`/back`)

Use this procedure when the user runs `/back [optional note or instruction]` or asks to finish/park the current question node and return to the parent research thread.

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
   - Prominently display the clickable jump-back link to the parent conversation:
     `[↩️ 点击回到父问题 [<parentCode>] <parentTitle> 继续主线](conversation://<parentSessionId>)`
   - Note that when they click back to the parent conversation and send their next message, the parent conversation will automatically receive this new conclusion.
