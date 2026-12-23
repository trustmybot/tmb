export type HelpKey = 'overview' | 'issues' | 'milestones' | 'labels' | 'tasks' | 'runs' | 'insights' | 'code' | 'issue' | 'task';

export interface HelpEntry {
  intro: string;
  layers?: { name: string; text: string }[];
  uses: string[];
}

export const HELP_USES_HEADING = 'Use It To';

export const HELP: Record<HelpKey, HelpEntry> = {
  overview: {
    intro: "A snapshot of this project's record: open issues, tasks by state, open feature branches and recent agent runs. It reads the project's .tmb/trajectory.db.",
    uses: ['Check what is open before you start a session.', 'See which agents are running now.'],
  },
  issues: {
    intro: 'Every issue in the record, with its type, priority, labels, milestone, assignees and how many of its tasks are closed. The planner opens issues from your requests; you can open and edit them here too.',
    uses: ['Switch between open and closed issues with the tabs above the list, each with its count under the filters in force.', 'Filter issues by author, milestone, type, label, assignee or priority, and sort by any column header.', 'Check which issues still have open tasks, and how many of an issue\'s sub-issues are closed, beside its title.', 'Open an issue for the planner with New issue, on the project\'s issue form where the repo has one, in a milestone it has or a new one.', 'Open an issue to read its notes and decisions.', 'Pin up to three issues per repo with the pin button at the start of a row: pinned rows stay above the list, under Pinned and marked with a filled pin, whatever the filters, search and sort. Pins are saved in the record and shared by everyone who opens this dashboard.'],
  },
  issue: {
    intro: "One issue's history: its notes, its decisions and the tasks it was split into. Beside it stand its assignees, labels, type, priority, milestone, the issues it is linked to, its feature branches, tasks and pull requests, and who took part. A decision stays in force until a later one says it replaces it; a later one that conflicts without saying so goes to the Human.",
    uses: ['Read why a decision was made.', 'Record a note or a decision for the planner to read.', 'Edit the title, body or milestone, or close the issue.', 'Edit the assignees, labels, type or priority beside the issue.', 'Link the issue to its parent, to an issue that blocks it or to the one it duplicates, and see how many of its sub-issues are closed.'],
  },
  milestones: {
    intro: 'Every milestone in the record, open or closed, with how many of its issues are open and closed and the percent complete, rounded down. A milestone is made when an issue names a new one; this page changes none.',
    uses: ['See how far each milestone is.', 'Switch between open and closed milestones.', 'Open a milestone to read its description and its issues, open ones first.'],
  },
  labels: {
    intro: "The project's one list of issue labels, by group, with how many open issues in every repo carry each. It is tmb's default list until you save a change here, which writes the project's own list to its labels setting. A change here never touches GitHub or an issue.",
    uses: ['Add, rename, describe or remove a label: your changes stay a draft until you press Save.', 'See how many open issues carry a label before you remove or rename it.', "See which area labels come from the code graph's areas; those are not edited here."],
  },
  tasks: {
    intro: 'All tasks across issues, each a unit of work a worker picks up in its own worktree. A task closes once its checks pass and its branch is folded in.',
    uses: ['Filter tasks by state, kind, feature branch or issue, and sort by any column header.', 'Check the last check run of each task.', 'Compare progress across issues.', 'Pin up to three tasks per repo with the pin button at the start of a row: pinned rows stay above the list, under Pinned and marked with a filled pin, whatever the filters, search and sort. Pins are saved in the record and shared by everyone who opens this dashboard.'],
  },
  task: {
    intro: "One task's spec, and a timeline of its work: each worker run, review and check run, oldest first. A review of a feature branch judges the whole branch, not this task alone.",
    uses: ['Check that the work matches the spec.', 'Follow how work and reviews took turns.', 'Open a review to read its findings, or a check run to read why it failed.', 'Find the branch, worktree or commit for this task.'],
  },
  runs: {
    intro: 'Each agent run and check run in one list, then tokens per session and per day, and each decision the gate made on a tool call. Rows are recorded as runs start and end and as the gate decides.',
    uses: ['Filter runs by kind (agent run or check), role, outcome, model or host, and sort by any column header.', 'Find check runs that failed and see why.', 'Find when and why a tool call was denied.', 'See which agents are still running.', 'Pin up to three runs or checks per repo with the pin button at the start of a row: pinned rows stay above the list, under Pinned and marked with a filled pin, whatever the filters, search and sort. Pins are saved in the record and shared by everyone who opens this dashboard.'],
  },
  insights: {
    intro: "Charts of the record over a period you pick, the last 7, 30 or 90 days, all time or your own From and To dates, filtered by role, model and effort: output, input and cache tokens by model, run time per role, closed tasks, tool calls, run outcomes, quality, flow and the slowest check commands. Quality shows how often work passes first time and where it fails: a task's first check run that failed because its worktree was not set up, such as a missing command or package, is counted apart from one the work failed; then reviews passed, the check commands that fail most, the tasks that used the most output tokens, stopped runs and what the gate refused. Flow shows how work moves: the time from a feature branch's first task to its pull request and on to its merge, where a branch reopened after a merge counts from the first task after it was reopened; what waits on the Human right now, whatever the period; issues opened, closed and still open; and the output tokens behind each closed issue. The record holds a merge's time only when tmb made the merge, so other merges are not measured. Token figures count the agent runs, each in the day or week it started, and the main sessions, such as the planner's, whose tokens fall in the day or week they were recorded in; each card says how many of each, and the charts keep the two apart. A session's tokens belong to no one repo and it records no effort, so with a repo or an effort chosen the token cards leave main sessions out and say so. Output tokens lead, since cache reads are so many that any total would show only them. Charts over time draw a column per week, from Monday, or per day: you choose, and a period of more than two weeks starts on weeks; a week the period cuts short is marked partial. A run time is the median with the 90th percentile beside it, and runs far longer than the rest are listed apart under the chart, each with a link. Each card says how many runs, tasks, reviews or check runs it rests on, and says so when they are few. Rows the record cannot measure, such as runs from before a measure existed or a session still in progress, are counted under each chart as not measured, never drawn or summed as zero. A chart whose rows name no agent run, such as closed tasks and check runs, says so under it when a filter is in force. Compare Periods puts two periods side by side under the same filters: Period 1 is the baseline and Period 2 the period you compare with it. For each measure, such as tokens, runs, run time and review and check pass rates, it shows both values and the change from Period 1, with an arrow, a signed number and a word. A count, tokens or a time changes in percent of Period 1; a rate changes in percentage points. A change is better or worse only past a threshold, named under the table, else about the same; a measure that is neither better higher nor lower says only up or down. When either period has too few rows behind a value, the change says too few to compare, with both counts. With nothing to measure in Period 1 there is no baseline, and the row says so.",
    uses: ['See where tokens and time go, by model and by role.', 'Compare two periods, such as this month and last, to see what got better or worse.', 'Check how often work passes its first review and its first check run, and where it fails.', 'See what waits on you now, and for how long.', 'Find the slowest check commands and the tools agents call most.'],
  },
  code: {
    intro: "The Code Graph: the project's code as a graph, read from the repo's .code-graph/graph.db at the base branch: folders, then a folder's files, then a file's classes and functions, one level at a time. Every function is there, the unnamed ones too, named by where they are used. Edges are calls and imports the graph could prove; calls it could not prove are counted on each function.",
    uses: [
      'See how the parts of the project call each other.',
      'Find a function by name and see who calls it and what it calls.',
      'Find the files the graph could not parse.',
      "See each SQL database's tables, columns and foreign keys in its own diagram, and copy it as Mermaid text.",
      "Index a repo's code graph with the Index button on its card or its page, or Re-index one that has a graph, which reuses the files already parsed; Rebuild from scratch, in the small menu beside Re-index, parses every file again. Index all repos indexes every repo in one run. It is tmb index, run in the project folder while the page keeps answering, and like tmb index it installs a missing language tool, which opening a page never does. The card shows the index queued, running, done or failed, each with an icon and a word, and a failure says why with a button to try again. A repo with no commit on its base branch has nothing to index, so it gets no button.",
    ],
  },
};

export const DETAIL_PAGE: Record<'issue' | 'task', string> = { issue: 'Issue Detail', task: 'Task Detail' };

export const PAGE_NAME: Record<HelpKey, string> = {
  overview: 'Overview',
  issues: 'Issues',
  milestones: 'Milestones',
  labels: 'Labels',
  tasks: 'Tasks',
  runs: 'Runs & Gates',
  insights: 'Insights',
  code: 'Code Graph',
  ...DETAIL_PAGE,
};

export function helpKey(tab: string, id: string | undefined): HelpKey {
  if (id && tab === 'issues') return 'issue';
  if (id && tab === 'tasks') return 'task';
  return tab in HELP && !(tab in DETAIL_PAGE) ? (tab as HelpKey) : 'overview';
}
