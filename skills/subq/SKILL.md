---
name: subq
description: >-
  Branch a research subquestion off the current discussion into a dedicated child
  node and independent Antigravity conversation, carrying over distilled parent
  context. Activate when the user invokes /subq or asks to split/fork/branch a
  side question or sub-problem out of the main thread.
---

# Branch a Research Subquestion (`/subq`)

Use this procedure when the user runs `/subq <subquestion>` (or asks to spin off a subquestion into its own child conversation) so the main research thread stays focused.

## Inputs from System Context

Read these two values directly from `<user_information>` in your system prompt (do **not** run shell commands to look them up):
- **`workspacePath`**: The active workspace root path under `Active Workspaces`.
- **`currentSessionId`**: The UUID under `Conversation ID`.

## Step-by-Step Procedure

1. **Ensure the current conversation is on the tree**:
   - Call `st_get_tree` with `{ workspacePath, currentSessionId }`.
   - **If no tree exists yet (`exists: false`) OR the current conversation is not bound to any node (`activeNodeId: null`)**:
     - Do **not** block or ask the user to run `/tree init` manually.
     - Distill the current conversation's overarching main research topic into `title`, `question`, and `contextSummary`, then call `st_create_root` with `{ workspacePath, title, question, contextSummary, currentSessionId }` to register the current conversation as Root `[1]` first.

2. **Distill high-signal parent context for the subquestion**:
   - Formulate a concise `title` (under ~35 characters) and a clear, self-contained `question` describing what the subquestion must answer or verify.
   - Write a thorough `contextSummary` (3–8 sentences or structured bullets) capturing everything the child conversation needs from the parent conversation:
     - Problem setup, key definitions, mathematical notation, or experimental parameters agreed so far;
     - Constraints, assumptions, or candidate hypotheses;
     - Why this subquestion matters to the parent question and what form of answer is needed back.

3. **Create the child node and spawn its conversation**:
   - Call `st_branch_subquestion` with:
     - `workspacePath`
     - `currentSessionId`
     - `title`
     - `question`
     - `contextSummary`
     - `spawnSession: true`
     - `autoSendPrompt: true`

4. **Present the jump card concisely**:
   - Show the user:
     1. The newly created node code and title (e.g., `🌿 [1.1] ...`);
     2. The prominent clickable link returned by the tool (`[👉 点击进入子问题对话](conversation://<newSessionId>)`);
     3. A brief summary of the inherited background sent to the child conversation, and remind them they can run `/back` in the child conversation once resolved to write the conclusion back and jump straight back here.
