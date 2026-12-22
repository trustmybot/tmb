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
    intro: "Charts of the record over a period you pick, the last 7, 30 or 90 days, all time or your own From and To dates, filtered by role, model and effort. Six tabs sort the charts by the question they answer, and the period, the baseline and the filters stay as you move between them. Each card says how many runs, tasks, reviews or check runs it rests on, and says so when they are few.",
    layers: [
      { name: 'Summary', text: 'Compare Periods puts two periods side by side under the same filters: Period 1 is the baseline and Period 2 the period you compare with it. For each measure it shows both values and the change from Period 1, with an arrow, a signed number and a word. A count, tokens or a time changes in percent of Period 1; a rate changes in percentage points. A rate or a time is better or worse only past a threshold, named under the table, else about the same. Tokens are only more or fewer, since using more of them is neither good nor bad by itself, and other counts only up or down. When either period has too few rows behind a value, the change says too few to compare, with both counts. With nothing to measure in Period 1 there is no baseline, and the row says so.' },
      { name: 'Work mix', text: "What the output tokens went to: by label, by issue type, by area and type, and by issue; then the tasks that used the most, and the tokens behind each closed issue. A run counts for the issue of its task, by the labels and type the issue has now. In the label chart a tile's size is its tokens; pick the group of labels above it, such as area, and press a tile to see its issues. An issue with several labels of the group counts under each, and the card says so. Issues with no label of the group, or no type, are a group of their own. A review of a whole feature branch belongs to no one issue, so it is counted apart, and main sessions are left out. The median per issue stands beside a type only from 10 measured runs. In the area and type grid a stronger shade is more tokens, each cell prints them, and a hatched edge marks few runs. Each table adds the run time and the total with input and cache tokens." },
      { name: 'Models', text: "Which models the agent runs used, and how much. The ring and the bars beside it show each model family's or vendor's share of the runs; choose which above it. A model's family and vendor are read from how its name begins, and one that tells neither is unknown. Workers and reviewers do different work, so each role has charts of its own, and so does each host. In the charts per run a box spans the middle half of a model's runs, its line is the median and its diamond the average; whiskers, from 20 runs, reach the 10th and the 90th percentile; and a model with fewer than 10 runs shows each run as a point and says few runs. The scale grows by multiples, so that one long run does not squeeze the rest. The table gives the average and the median of tokens and time per run and per task, a task being the sum of its runs of one role by one model. In Compare Periods, bars to the right of the middle line mean a model used more output tokens per run than in Period 1, to the left fewer, and no clear difference means that either period has fewer than 10 runs of it, or that the 95% intervals of the two medians overlap. Then output, input and cache tokens over time, a card for each kind, since cache reads are so many that any total would show only them; then run time, tool calls, output tokens and cache hits by role, and the tools called most. A chart names the seven models with the most output tokens and sums the rest as other; its table names them all. Token figures count the agent runs, each in the day or week it started, and the main sessions, such as the planner's, whose tokens fall in the day or week they were recorded in; the charts keep the two apart. A session's tokens belong to no one repo and it records no effort, so with a repo or an effort chosen the token cards leave main sessions out and say so. Runs far longer than the rest are listed apart under the chart, each with a link." },
      { name: 'Prompts', text: "Whether a new version of tmb works better or worse. The record keeps no version of a prompt yet, so the tmb version each run started on stands for its prompts and skills; the host and the model may have changed with it, and the table names both. Each role has a panel for each of four measures: how often a task's first check run passed, output tokens per run, run time, and reviews until the first pass. A point is one version, oldest first, with its counts printed under it, and the whisker is its 95% interval: the true value is likely between its ends. A hollow point has fewer than 10 rows behind it and says few runs, few tasks or few reviewed. Points are not joined, since versions are not evenly spaced in time. Each version is compared with the one before it, in words: up or down, or no clear difference when either is a hollow point or their intervals overlap. A task and a reviewed branch count once for each role, under the version of the role's first run on it, with all its reviews so far. An interval of a median or an average resamples whole issues, so runs of one issue alone have none. Versions that cannot be put in order, and runs that recorded no version, stand last." },
      { name: 'Quality', text: "How often work passes first time and where it fails. A task's first check run that failed because its worktree was not set up, such as a missing command or package, is counted apart from one the work failed. How work held up shows, for tasks and for feature branches apart, how often they passed first time, how often they were reopened later, and how often work that passed here failed a check on the remote; the whisker under each bar is its 95% interval, also printed. A task is taken by its first check run and a branch by its first review, each counted over its whole life. A task sent back to fix its open pull request counts as a failed remote check, and so does a branch whose pull request ever recorded failed checks. Why tasks were reopened lists the cause each time. In Runs and tokens per task each point is a task: a circle passed first time, a diamond failed its first check or was reopened, a triangle has no check result; both axes grow by multiples, points with the same number of runs stand side by side, and a press opens the task. With the keyboard, tab to the chart and move with the arrow keys. Then reviews passed, the check commands that fail most, how runs ended and why they stopped, and what the gate refused." },
      { name: 'Flow', text: "How work moves: closed tasks; issues opened, closed and still open; the slowest check commands; the time from a feature branch's first task to its pull request and on to its merge, where a branch reopened after a merge counts from the first task after it was reopened; and what waits on the Human right now, whatever the period. The record holds a merge's time only when tmb made the merge, so other merges are not measured." },
      { name: 'Reading a chart', text: "Charts over time draw a column per week, from Monday, or per day: you choose, and a period of more than two weeks starts on weeks; a week the period cuts short is marked partial. A model keeps its pattern and tint when you change the period or the filters. A run time is the median; the 90th or 95th percentile stands beside it only from 20 runs, and under that the card says few runs. Rows the record cannot measure, such as runs from before a measure existed or a session still in progress, are counted under each chart as not measured, never drawn or summed as zero. A chart whose rows name no agent run, such as closed tasks and check runs, says so under it when a filter is in force." },
    ],
    uses: ['See whether one area or one type of issue uses more tokens than another, and which issues used the most, on Work mix.', 'See which model runs the most, and what each uses per run and per task, on Models.', 'See where tokens and time go, by model and by role, on Models.', 'See whether a model uses more or fewer tokens per run than it did, with Compare Periods on Models.', 'Compare two periods, such as this month and last, on Summary, to see what got better or worse.', 'See whether a new tmb version passes more often, takes longer or uses more tokens than the one before it, on Prompts.', 'Check how often work passes its first review and its first check run, and where it fails, on Quality.', 'See why tasks go back to work, and which tasks took the most runs and tokens, on Quality.', 'See what waits on you now, and for how long, on Flow.', 'Find the slowest check commands on Flow and the tools agents call most on Models.'],
  },
  code: {
    intro: "The Code Graph: the project's code as a graph, read from .tmb/graph.db at the base branch: folders, then a folder's files, then a file's classes and functions, one level at a time. Every function is there, the unnamed ones too, named by where they are used. Edges are calls and imports the graph could prove; calls it could not prove are counted on each function.",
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
