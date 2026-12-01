# Labels

The issue labels on trustmybot/tmb, tmb's own board, as [`.github/labels.toml`](../../.github/labels.toml) holds them, and how a contributor uses them. The design of fields and labels is in [ISSUES.md](../architecture/ISSUES.md).

Priority is GitHub's Priority field, not a label. Planned (trustmybot/tmb#403): type leaves the labels for GitHub's issue types, a move that waits for the board to gain the issue types Improvement, Docs, Test, Chore and Research, since GitHub has only Task, Bug and Feature today. Built: `tmb feedback` sends the issue type Bug ([ISSUES.md](../architecture/ISSUES.md) has when it lands).

## Rule: one type, one priority, one area

Every issue carries exactly **one type**, **one priority** and **one area**. Themes are optional. An issue that misses the rule keeps `status/needs-triage` until it is fixed.

```mermaid
flowchart LR
    F["issue form"] --> L["type/ label + status/needs-triage"]
    T["tmb feedback, through GitHub's CLI"] --> W["feedback-labels workflow"]
    W --> L
    L --> M["maintainer sets the Priority field and area/"]
    M --> D["removes status/needs-triage, sets the milestone"]
```

To add, rename or remove a label, change [`.github/labels.toml`](../../.github/labels.toml), run `bun scripts/labels.ts --write` to remake this page's tables, and after the pull request merges run `bun scripts/labels.ts --sync` to make GitHub's labels match (`--prune` also deletes the ones the file lacks).

## Canonical list

<!-- labels.toml group=type -->
### Type — exactly one

Planned (trustmybot/tmb#403): type moves to GitHub's issue types, one type per label below, and these seven labels go. The move waits for the board to gain the issue types Improvement, Docs, Test, Chore and Research, since GitHub has only Task, Bug and Feature today.

| Label | Means |
|---|---|
| `type/bug` | Something isn't working |
| `type/feature` | New feature or request |
| `type/improvement` | Refactor / polish / quality work |
| `type/docs` | Documentation-only changes |
| `type/test` | Test-only changes |
| `type/chore` | Tooling, deps, release mechanics |
| `type/research` | Papers, experiments and open design questions |
<!-- /labels.toml -->

### Priority — exactly one

Priority is GitHub's built-in Priority field. The board has no priority label.

| Value | Means |
|---|---|
| Urgent | Critical — broken-in-prod class |
| High | Blocks meaningful workflows |
| Medium | Quality / UX |
| Low | Polish / nice-to-have |

<!-- labels.toml group=area -->
### Area — exactly one

| Label | Means |
|---|---|
| `area/workflow` | Issues, tasks, feature branches, review, the gate and its guards |
| `area/trajectory` | The record: its store, its tools, sessions, the syncer, migration from the plugin |
| `area/code-graph` | Indexing, lookups, concepts |
| `area/roles` | The planner, worker and reviewer prompts |
| `area/adapters` | Host adapters and what setup writes for a host |
| `area/dashboard` | The local web page |
| `area/distribution` | Build, install, update, release channels, CI |
<!-- /labels.toml -->

<!-- labels.toml group=theme -->
### Theme — optional

| Label | Means |
|---|---|
| `theme/design-gap` | The docs are silent on something the work needs |
| `theme/docs-drift` | Code, an issue or a request disagrees with the docs |
| `theme/false-block` | A guard or gate blocked something it should have allowed |
| `theme/prompt` | Agent prompts, roles or skills |
| `theme/regression` | Something that worked before stopped working |
| `theme/tech-debt` | Shortcut or leftover that should be cleaned up |
| `theme/token-burn` | Cost/perf cleanup to reduce LLM/API token consumption |
<!-- /labels.toml -->

<!-- labels.toml group=status -->
### Status — at most one

Set by the form, removed by a maintainer.

| Label | Means |
|---|---|
| `status/needs-triage` | Missing a type, a priority or an area; stays until all three are set |
<!-- /labels.toml -->

<!-- labels.toml group=decision -->
### Decision — at most one

What the planner decided for the Human.

| Label | Means |
|---|---|
| `decision/needs-human` | bro decided something on the Human's behalf; the body lists those decisions in one section |
| `decision/human-reviewed` | The Human answered the decisions bro listed |
<!-- /labels.toml -->

## Checks

| Piece | What it does |
|---|---|
| `.github/ISSUE_TEMPLATE/` | Bug, Improvement, Feature and Research forms. Each sets its `type/` label and `status/needs-triage`. Blank issues are disabled; a security problem goes to the security policy, never an issue. |
| The bug form's Area answer | Optional, and a guess: Workflow, Record, Code graph, Roles, Host setup, Dashboard, Install and update. The maintainer sets the `area/` label. |
| `.github/workflows/feedback-labels.yml` | On an issue opened with the marker `tmb feedback` leaves in its body, adds the labels of the form the marker names. A report filed through GitHub's CLI carries no labels of its own. |
| [`.github/labels.toml`](../../.github/labels.toml) | The one labels file: each group with its count rule, each label with its description and GitHub color, and the bug form's Area answers mapped to `area/` labels. This page's canonical tables and the board's labels are both made from it (trustmybot/tmb#435). |
| `scripts/labels.ts` | `--write` remakes this page's canonical tables from the file, between their `labels.toml` comment markers. `--check` exits non-zero when the page differs from the file. `--sync` creates and edits GitHub's labels with `gh label create --force` to match the file, and lists the labels GitHub has that the file lacks; it deletes them only with `--prune`. |
| A workflow that turns the form's Area and Impact answers into labels, and adds or removes `status/needs-triage` by itself | Planned (trustmybot/tmb#435). |
| `tests/unit/scripts/labels.test.ts` | Fail when this page differs from the file, when a form under `.github/ISSUE_TEMPLATE/` sets a label the file lacks, or when a bug-form Area option maps to no area label; and run `--sync` against a stubbed GitHub CLI. |

## Filing with labels

Whoever files an issue, a contributor or an agent working on tmb, applies one type label, one area label and the Priority field from the list above ([README.md](README.md#issues) has the forms).

- **No label fits.** Propose a new one in a pull request to this page; never make up a label on the spot.
- **Edge case.** No label marks an issue as stale: it would only repeat the issue's last-update time. Search by that time instead (`gh issue list --state open --search 'updated:<YYYY-MM-DD>'`).
