# Workflow examples

Use these shapes when the skill needs them.

| Situation | What to write |
|---|---|
| Order matters | State the dependency. For example, reuse the worker brief returned by `task_start` and fetch `task_brief` only if that brief is missing or stale. |
| The next action depends on evidence | Name the evidence and the decision. For example, use failed-check output to decide whether a fix fits the task scope. |
| Work crosses systems | State what passes between them and where it goes. Verify the role and permissions before writing the procedure. |
| A check can run deterministically | Call the project's validator or the TMB tool that enforces the invariant. Explain what to do with the result. |
| A failure needs recovery | Give the diagnostic that distinguishes a retry from an escalation. Keep rare recovery detail in a linked reference. |

Start with a real task or precedent. Include details that change the result, such as local paths, output conventions or a recurring failure. When an invariant lacks product enforcement, record the gap with its impact and the appropriate owner where the workflow allows.
