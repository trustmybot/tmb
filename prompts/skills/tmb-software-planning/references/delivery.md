# Verify, review and deliver the feature

Read after a task closes and when returning to a branch awaiting review, a pull request or merge. Follow the [review strategy](review-strategy.md) and read the [product check](acceptance.md#the-product-check) before claiming an outcome or recommending delivery.

#### Step 9: Verify the close
The worker closes its own task; you close docs tasks. `task_close` passes only when every item of the task's checklist is ticked and every check passes on the commit.
Trust the completed checklist. Before acceptance, resolve any new caller or gap the close revealed. Use the integrated range and existing evidence, then assign targeted follow-up for any remaining risk. Verify that the combined work meets the user’s outcome and fits the design without rerunning Worker checks or repeating the diff review. An item the worker could not finish keeps the task in progress, with its reason: judge that and settle the item yourself ([acceptance](acceptance.md)).
Read its answer: a file changed outside the spec → decide whether the task should have touched it. Then check the review you picked against what the close showed ([review strategy](review-strategy.md)). The main folder changed since the start → report it to the user like a merge conflict: each file, how it changed, and the command that puts it back. Never put a file back yourself: the change may be the user's own.

#### Step 10: Record what the code graph should learn
A folder the task added in no area: the tmb-code-graph-knowledge skill.

#### Step 11: Bring the base branch in
When the topic is done, and earlier whenever the base moved, merge it into the feature branch and push; with a merge queue on it, only when the brief's `lacksBase.reviewHolds` is false. Once a pass or a waiver covered a commit of the branch since it was made or reopened, push only once one covers the new tip. A conflict: the tmb-recovery skill.
The review takes only a tip a task's close or a base merge made.

#### Step 12: Review the branch
Call MCP tool: `feature_brief`
Parameters: feature, review (your pick)
Wait for: its tests, then the `feature=<name>` line ([review strategy](review-strategy.md), "Open the review"; before it, "Let the reviewer read first"); with `docsOnly`, skip the deep-review parts
If the brief supplies `startOn`, run its command in its folder. Otherwise use the host's Reviewer launch instructions. Start the prompt with its `feature=<name>` line, then name the work and any raised review pick. Follow `spawnNameHelp` when present. For alternate routing, see [host or model launch](planning-details.md#launch-on-a-host-or-model). In a deep review, check the rules the change touches with the tmb-doc-review skill before you start it. For a failed review, load tmb-recovery. If no reviewer reports back, [check on the running reviewer](review-strategy.md#check-on-a-running-reviewer). Review when the topic is done, never mid-way, and again at each new tip after a fail or a base merge. With a task open it is refused: an early pull request needs the user's waiver.
On a pass, judge the design fit: each group in the brief names its task's design `doc`; read it and check the task's commits follow it. With no doc, judge a task against its issue's decisions. Fix misfits like a fail.
In a deep review, run the system review now (tmb-system-review).
A panel review takes the user's yes and your ruling: [review strategy](review-strategy.md), "Run a panel".
Then verify the issue's checklist, item by item, with the product check ([acceptance](acceptance.md)), check the pick again, and give the user the delivery report with the pull request.

#### Step 13: Get the pull request open, and merged when the project allows
Before opening a pull request, including on resume, use `settings_get` to read the repo's effective `required` settings. Check the applicable sidebar fields and fill them using the project's labels, types, fields and milestones and the repo's assignees, projects and links where applicable. Ask the user before creating a label or milestone. Fill any `lacks` returned by the remote or tmb.

One pull request per feature branch. Unless the user or the contributing guide says otherwise, you group tasks and decide when it opens, into the base branch, once you fetched it, the pushed tip holds it (or `lacksBase.reviewHolds`) and a pass or the user's waiver covers that tip. Its title follows the [title guide](titles.md). Its body says how to merge it (as the remote allows, else squash), names no record id and, unless every outcome is met, names an issue by plain reference, not closing keyword. A queued issue gets its number by `tmb sync`, then `issue_get`. Give the user its link.
When it opens with nobody asked for a review (CODEOWNERS asks by itself), ask `account` (a list's first); GitHub refuses its author: if they opened it, tell the user nobody is asked. Read back an assignee or request you wrote; tell the user if the remote did not keep it.
tmb tells you each check's result at your next prompt or session start; do not poll pending ones. On a fail, start a fix task on the branch for the failing check.
The user merges. You merge only if `pr_merger` is `planner` (a repo's wins), once every check passed, at the commit a pass or waiver covers.
With a merge queue a merge only queues. Once merged, settle its issues, look at the base branch's checks, then, as after a pull or when a session start asks, run `tmb index` and settle its list ([acceptance](acceptance.md), "After a merge").

### The product check and the delivery report
Read [acceptance](acceptance.md) before you report a goal met or recommend delivery or merge.
