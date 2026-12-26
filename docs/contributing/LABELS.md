# Labels

The issue labels on trustmybot/tmb, tmb's own board, as [`.github/labels.toml`](../../.github/labels.toml) holds them, and how a contributor uses them. The design of fields and labels is in [ISSUES.md](../architecture/ISSUES.md).

Type and status are not labels: GitHub stores both, as its issue type (trustmybot/tmb#403) and its [issue status](#status--exactly-one). Priority is an [issue field](#priority--exactly-one) of the organization. tmb's own priority follows it. `tmb feedback` sends the issue type Bug ([ISSUES.md](../architecture/ISSUES.md) has when it lands).

## Rule: one area label, the Priority field and the issue type

Every issue carries exactly **one area label**, **one issue type**, a value in **the Priority field** and **a milestone**. Themes are optional. No label marks an issue that misses one of them.

```mermaid
flowchart LR
    F["issue form"] --> T["issue type"]
    B["tmb feedback, through GitHub's CLI"] --> T
    T --> A["the Area and Impact answers set a first area label and priority"]
    A --> M["maintainer corrects them, fills in what is missing and sets the milestone"]
```

To add, rename or remove a label, change [`.github/labels.toml`](../../.github/labels.toml), run `bun scripts/labels.ts --write` to remake this page's tables, and after the pull request merges run `bun scripts/labels.ts --sync` to make GitHub's labels match (`--prune` also deletes the ones the file lacks).

## Canonical list

### Type — exactly one

Type is GitHub's issue type, set on the issue, not a label.

| Issue type | Means |
|---|---|
| Bug | Something isn't working |
| Feature | New feature or request |
| Improvement | Refactor / polish / quality work |
| Docs | Documentation-only changes |
| Test | Test-only changes |
| Chore | Tooling, deps, release mechanics |
| Research | Papers, experiments and open design questions |

### Status — exactly one

Status is GitHub's issue status, set on the issue, not a label: Draft, Backlog, Todo, In progress or In review while it is open; Done, Not planned or Duplicate once it is closed. tmb moves it with the work, only forward ([ISSUES.md](../architecture/ISSUES.md#an-issues-status)). Set Draft or Todo by hand.

### Priority — exactly one

Priority is an issue field on GitHub, which the organization defines, not a label. A change to it comes into tmb's record with the next sync ([TRAJECTORY.md](../architecture/TRAJECTORY.md#the-priority-follows-githubs-field)).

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
| `area/workflow` | Issues, tasks, reviews, labels, onboarding, and the roles' prompts and skills |
| `area/trajectory` | The record: its store, its tools, sessions, the syncer, migration from the plugin |
| `area/communication` | What moves between places: the syncer (GitHub and this computer) and bro2bro (sessions on it) |
| `area/code-graph` | How tmb uses code-graph: its version, language tools, lookups, areas and concepts |
| `area/adapters` | Host adapters and what setup writes for a host |
| `area/dashboard` | The local web page |
| `area/distribution` | Build, install, update, release channels, CI |
<!-- /labels.toml -->

<!-- labels.toml group=theme -->
### Theme — optional

| Label | Means |
|---|---|
| `theme/design-gap` | The docs are silent on something the work needs |
| `theme/tech-debt` | Shortcut or leftover that should be cleaned up |
| `theme/token-burn` | Cost/perf cleanup to reduce LLM/API token consumption |
<!-- /labels.toml -->

<!-- labels.toml group=decision -->
### Decision — at most one

What the planner decided for the user.

| Label | Means |
|---|---|
| `decision/needs-human` | bro decided something on the user's behalf; the body lists those decisions in one section |
| `decision/human-reviewed` | The user answered the decisions bro listed |
<!-- /labels.toml -->

## Checks

| Piece | What it does |
|---|---|
| `.github/ISSUE_TEMPLATE/` | Bug, Improvement, Feature and Research forms. Each sets its issue type and no label; Docs, Test and Chore have no form. Blank issues are disabled; a security problem goes to the security policy, never an issue. |
| The forms' Area answer | Optional, and a guess: Workflow, Record, Code graph, Roles, Host setup, Dashboard, Install and update. It sets a first `area/` label; the maintainer corrects it. |
| The bug form's Impact answer | Required. It sets a first priority: High, Medium or Low, never Urgent. The maintainer corrects it. |
| `.github/workflows/feedback-labels.yml` | On an issue opened with the marker `tmb feedback` leaves in its body, adds the labels of the form the marker names, if the form names any; today none does. A report filed through GitHub's CLI carries no labels of its own. |
| [`.github/labels.toml`](../../.github/labels.toml) | The one labels file: each group with its count rule, each label with its description and GitHub color, the forms' Area answers mapped to `area/` labels, and the bug form's Impact answers mapped to priorities. This page's canonical tables and the board's labels are both made from it (trustmybot/tmb#435). |
| `scripts/labels.ts` | `--write` remakes this page's canonical tables from the file, between their `labels.toml` comment markers. `--check` exits non-zero when the page differs from the file. `--sync` creates and edits GitHub's labels with `gh label create --force` to match the file, and lists the labels GitHub has that the file lacks; it deletes them only with `--prune`. |
| `.github/workflows/form-answers.yml` | On an issue opened, or by hand for one issue number, runs `scripts/form-answers.ts`: it sets the `area/` label and the Priority field from the form's Area and Impact answers, as `.github/labels.toml` maps them (trustmybot/tmb#435). An `area/` label or a priority already there is kept, and text that is not exactly one of the form's options sets nothing. |
| `tests/unit/scripts/labels.test.ts` | Fail when this page differs from the file, when a form under `.github/ISSUE_TEMPLATE/` sets a label the file lacks or misses its issue type, or when a form's Area option maps to no area label or a bug-form Impact option to no priority; and run `--sync` against a stubbed GitHub CLI. |

## Filing with labels

A form sets the issue type, and its Area and Impact answers set a first area label and priority; a value already there is kept. A maintainer corrects them, fills in what is missing and sets the milestone, from the list above ([README.md](README.md#issues) has the forms).

- **No label fits.** Propose a new one in a pull request that changes `.github/labels.toml`, which `bun scripts/labels.ts --write` turns into this page's tables; never make up a label on the spot.
- **Edge case.** No label marks an issue as stale: it would only repeat the issue's last-update time. Search by that time instead, for example (`gh issue list --state open --search 'updated:<YYYY-MM-DD>'`).
