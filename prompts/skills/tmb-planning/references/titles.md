# Titles for issues, tasks and pull requests

A title is read in a list, beside many others. An issue states a problem; a task or a pull request says what is done about it.

| | Issue | Task | Pull request |
|---|---|---|---|
| Says | What is wrong or missing | One change to make | What the whole branch changes |
| Form | States the problem, never the fix | Starts with a verb | Starts with a verb |
| Prefix | The project's own, such as a type emoji | None | The project's own, such as `fix(cli):` |
| Length, without the prefix | 3 to 7 words, 10 at most | The same | The same |
| A bug | Slow session start | Run doctor after the session start | fix(cli): Stop session starts waiting for doctor |
| A feature | No package manager install | Add a Homebrew formula | feat(cli): Add Homebrew install |

- **One point.** A list, or a second change after "and", goes in the body or gets a title of its own.
- **No detail.** The cause, a condition ("when ...") and an issue's number go in the body.
- **No repeats.** Leave out what a label or the prefix already shows, such as the area.
- **Specific.** It tells itself apart in the list: "Slow session start", not "Slow" or "Fix bug".

| | Too long | Better |
|---|---|---|
| Issue | A project in a subfolder of its repo gets no linked packages in its worktrees | No linked packages in subfolder projects |
| Task | A role can ask the planner a question midway, and goes on in the same conversation once it is answered | Let a running role ask the planner |

The project's own title convention wins where it has one. No tool refuses a title for its length.
