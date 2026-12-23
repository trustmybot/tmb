import { MAX_PERIODS } from '../../../compare-periods.ts';


export type HelpKey = 'overview' | 'issues' | 'milestones' | 'labels' | 'types' | 'tasks' | 'runs' | 'insights' | 'code' | 'issue' | 'task';

/** How to do one thing on a page: its steps in order. A name in square brackets is a control's, in the words the page shows on it. */
export interface HelpGuide {
  name: string;
  steps: readonly string[];
}

export interface HelpEntry {
  /** One sentence: what the page, or the word, is. */
  intro: string;
  guides?: readonly HelpGuide[];
}

export type StepPart = { text: string; control: boolean };

/** A step's text in order, each control's name apart and without its brackets. */
export function stepParts(step: string): StepPart[] {
  return step
    .split(/(\[[^\]]+\])/)
    .filter((part) => part !== '')
    .map((part) => (part.startsWith('[') ? { text: part.slice(1, -1), control: true } : { text: part, control: false }));
}

const pinGuide = (what: string): HelpGuide => ({
  name: `Keep ${what} at the top`,
  steps: [
    'Press the pin icon at the start of a row. You can pin up to three rows in each repo.',
    'Find the row under [Pinned], above the list. It stays there whatever you search, filter or sort.',
    'Press its pin icon again to unpin it. Everyone who opens this dashboard sees the same pins.',
  ],
});

export const HELP: Record<HelpKey, Required<HelpEntry>> = {
  overview: {
    intro: 'This page shows what is open, what is running and what needs you in this project.',
    guides: [
      {
        name: 'See what needs you',
        steps: [
          'Look at [Needs Attention]. Each row says what went wrong and who can resolve it.',
          'Press the name in a row to open the work it is about.',
        ],
      },
      {
        name: 'See what the agents are doing',
        steps: [
          'Look at [Live Activity]. Agents still running come first, with the time they have taken so far.',
          'Press the name beside an agent to open the task or the feature branch it works on.',
          'Press [View All Runs] for the full list.',
        ],
      },
      {
        name: 'Check the totals',
        steps: [
          'Read the row of numbers at the top of the page.',
          'Press [Open Issues], [Tasks in Progress], [Open Feature Branches] or [Agents Running] to open the list for that number.',
          'Look at [Tasks by State] to see how many tasks are at each stage.',
        ],
      },
      {
        name: 'See how work is going over time',
        steps: [
          'Look at the two charts in the middle of the page: tokens used and tasks closed.',
          'Press [Open Tokens in Insights] or [Open Closed Tasks in Insights] under a chart to see it with its filters.',
        ],
      },
    ],
  },
  issues: {
    intro: 'This page lists the issues of this project: the pieces of work that were asked for.',
    guides: [
      {
        name: 'Find an issue',
        steps: [
          'Press the [Open], [Active] or [Closed] tab above the list. The number on each tab is how many issues it holds.',
          'Look under [Active] for the open issues someone is working on now, in progress or in review.',
          'Press [Search] and type part of a title, a label, a milestone or an id. The list shortens as you type.',
        ],
      },
      {
        name: 'Filter and sort',
        steps: [
          'Press a filter above the list: [Status], [Author], [Milestone], [Type], [Label], [Assignee] or [Priority].',
          'Pick a value. The number beside it is how many issues have it.',
          'Press a column name, such as [Priority], to sort by it. Press it again to turn the order around.',
          'Press [Clear filters] to see every issue again.',
        ],
      },
      pinGuide('an issue'),
      {
        name: 'Open an issue',
        steps: [
          'Press a row to read the issue, its notes and its tasks.',
          'Press the number under [Remote] to open the same issue on GitHub in a new tab. It is empty for an issue kept only here.',
        ],
      },
      {
        name: 'Create an issue',
        steps: [
          'Press [New issue] above the list.',
          'If you see [Repo (required)], pick the repo the issue belongs to.',
          'If you see [Issue form], pick the form that fits.',
          'Type a [Title] and fill in the fields under it.',
          'Set the [Type], [Priority], [Labels] and [Milestone] if you know them.',
          'Press [Create issue]. The new issue opens.',
        ],
      },
      {
        name: 'Manage labels, types and milestones',
        steps: ['Press [Labels] above the list to see or change the labels issues can have.', 'Press [Types] above the list to see or change the types issues can have.', 'Press [Milestones] above the list to see how far each milestone is.'],
      },
    ],
  },
  issue: {
    intro: 'This page shows one issue: what was asked, what was said and decided since, and the work done for it.',
    guides: [
      {
        name: 'Read what happened',
        steps: [
          'Start with the first box, which holds the request itself.',
          'Read down the page: notes and decisions follow from oldest to newest.',
          'Look for [Newest decision]. An [Earlier decision] still counts unless a later one says it replaces it.',
        ],
      },
      {
        name: 'Add a note or a decision',
        steps: [
          'Go to the text box at the bottom of the page and type under [Write].',
          'Press [Preview] to see how it will look.',
          'Beside [Record as], pick [Note] or [Decision].',
          'Press [Add Note] or [Record Decision]. The planner reads it the next time it looks at this issue.',
        ],
      },
      {
        name: 'Change the issue',
        steps: [
          'Press [Edit] under the title.',
          'Change the [Title], the [Body] or the [Milestone].',
          'Press [Save], or [Cancel] to leave it as it was.',
          'For [Assignees], [Labels], [Type] or [Priority], press [Edit] beside that name in the side column, then [Save].',
          'If a name has no [Edit], the issue comes from GitHub. Press the link under that name to change it there.',
        ],
      },
      {
        name: 'Link it to another issue',
        steps: [
          'Press [Add] beside [Relationships] in the side column.',
          'Pick how the two are linked: [Parent], [Sub-issue], [Blocked by], [Blocks] or [Duplicate of].',
          'Type part of the other issue in [Search issues by title].',
          'Press the issue you want in the list that appears.',
        ],
      },
      {
        name: 'Follow the work',
        steps: [
          'Look at [Development] in the side column.',
          'Press a name under [Tasks] to open that task.',
          'Press a link under [Pull Requests] to open it in a new tab.',
        ],
      },
      {
        name: 'Close or reopen it',
        steps: ['Go to the bottom of the page.', 'Press [Close Issue] and confirm.', 'On a closed issue, press [Reopen Issue] in the same place to open it again.'],
      },
    ],
  },
  milestones: {
    intro: 'This page shows the milestones of this project, each a group of issues to finish together, and how far each one is.',
    guides: [
      {
        name: 'See how far a milestone is',
        steps: [
          'Press [Open] or [Closed] above the cards.',
          'Read the bar on a card: it fills as the issues of the milestone are closed.',
          'Press the name of a milestone to read about it and see its issues.',
          'Press [All milestones] to come back.',
        ],
      },
      {
        name: 'Find an issue in a milestone',
        steps: ['Press the name of a milestone.', 'Press a column name, such as [Priority] or [Status], to sort the issues.', 'Press a row to open the issue.'],
      },
      {
        name: 'Make a new milestone',
        steps: [
          'Press [Issues] at the top of the page to go back to the issues.',
          'Create an issue, or edit one, and type the new name as its milestone.',
          'Save the issue. The milestone then shows here.',
        ],
      },
    ],
  },
  labels: {
    intro: 'This page shows the labels that issues in this project can have, in groups, with how many open issues have each.',
    guides: [
      {
        name: 'Add a label',
        steps: ['Press [Add a label] on the group it belongs to.', 'Type a [Name] and a [Description].', 'Press [Done].', 'Press [Save] at the bottom of the page. Nothing changes until you do.'],
      },
      {
        name: 'Change or remove a label',
        steps: [
          'Read how many open issues have the label, under its description.',
          'Press [Edit] beside it, change the [Name] or the [Description], then press [Done].',
          'Or press [Remove] beside it.',
          'Press [Undo] beside a label to take its change back.',
          'Press [Save] at the bottom of the page. Issues that already have the label keep it.',
        ],
      },
      {
        name: 'Drop all your changes',
        steps: ['Press [Discard] at the bottom of the page. It shows only while you have unsaved changes.'],
      },
      {
        name: "Go back to tmb's defaults",
        steps: ["Press [Back to tmb's defaults] at the bottom of the page.", 'Read which labels the list being removed holds.', "Press [Remove the project's own list]. Issues that already have a label keep it."],
      },
      {
        name: 'When there are no buttons',
        steps: [
          'Read the line at the top of the page. It says when the list comes from somewhere else and is read only here.',
          'Look for [From the code graph] beside a label. Such a label is named after a part of the code, so it has no [Edit].',
        ],
      },
    ],
  },
  types: {
    intro: 'This page shows the types that issues in this project can have, such as a bug or a feature, with how many open issues have each.',
    guides: [
      {
        name: 'Add a type',
        steps: ['Press [Add a type].', 'Type a [Name], and what the type means as its [Description].', 'Press [Done].', 'Press [Save] at the bottom of the page. Nothing changes until you do.'],
      },
      {
        name: 'Change or remove a type',
        steps: [
          'Read how many open issues have the type, under its description.',
          'Press [Edit] beside it, change the [Name] or the [Description], then press [Done].',
          'Or press [Remove] beside it.',
          'Press [Undo] beside a type to take its change back.',
          'Press [Save] at the bottom of the page. Issues that already have the type keep it.',
        ],
      },
      {
        name: 'Drop all your changes',
        steps: ['Press [Discard] at the bottom of the page. It shows only while you have unsaved changes.'],
      },
      {
        name: "Go back to tmb's defaults",
        steps: ["Press [Back to tmb's defaults] at the bottom of the page.", 'Read which types the list being removed holds.', "Press [Remove the project's own list]. Issues that already have a type keep it."],
      },
      {
        name: 'When there are no buttons',
        steps: ['Read the line at the top of the page. It says when the list comes from somewhere else and is read only here.'],
      },
    ],
  },
  tasks: {
    intro: 'This page lists the tasks of every issue: the pieces of work that agents pick up and finish.',
    guides: [
      {
        name: 'Find a task',
        steps: ['Press [Search] and type part of a title, a branch, an issue or an id.', 'Press a row to open the task.'],
      },
      {
        name: 'Filter and sort',
        steps: [
          'Press a filter above the list: [State], [Kind], [Feature branch], [Issue] or [Remote check].',
          'Pick a value. The number beside it is how many tasks have it.',
          'Press a column name, such as [Updated], to sort by it. Press it again to turn the order around.',
          'Press [Clear filters] to see every task again.',
        ],
      },
      {
        name: 'Find tasks that had trouble',
        steps: [
          'Look under [Last check] to see whether the last checks passed.',
          'Press [Remote check] and pick a value to see tasks tied to a check that failed on GitHub.',
          'Press [Agent runs] at the top of its column to sort by how many times agents worked on each task.',
        ],
      },
      {
        name: 'See what a task used',
        steps: [
          'Look under [Tokens] for how much the agents read and wrote, and under [Amount] for what that cost.',
          'Both add up the work on the task, its reviews and the reviews of its whole feature branch.',
          'A branch review is counted in each task of its branch, so adding up the tasks of a branch gives more than the branch used.',
        ],
      },
      pinGuide('a task'),
    ],
  },
  task: {
    intro: 'This page shows one task: what the agent was asked to do, and everything that happened while it was done.',
    guides: [
      {
        name: 'Read what was asked',
        steps: [
          'Look at [Spec]. [Intent] says what the task should achieve.',
          'Read [Criteria] for what must be true when it is done, and [Checks] for the commands that must pass.',
          'To change a task, ask the planner. It cannot be edited here.',
        ],
      },
      {
        name: 'Follow the work',
        steps: [
          'Look at [Timeline]. It runs from oldest to newest: work, checks and reviews.',
          'Press a line to open it. A [Check run] shows each command and its output, and a review shows its findings.',
          'In an open line, press [Open this run on Runs & Gates] or [Open this check run on Runs & Gates] to find it in the full list.',
        ],
      },
      {
        name: 'See what it used',
        steps: [
          'Read the tokens and the amount under the title. They add up the work on this task, its reviews and the reviews of its whole feature branch.',
          'A branch review is counted in each task of its branch, so adding up the tasks of a branch gives more than the branch used.',
          'Press a line under [Timeline] to see the tokens and the cost of that run.',
        ],
      },
      {
        name: 'Find its branch and commit',
        steps: ['Look at the side column for [Branch], [Worktree] and [Commit].', 'Press the name beside [Feature] to see the other tasks of the same feature branch.'],
      },
    ],
  },
  runs: {
    intro: 'This page lists each time an agent worked or a check ran, and what tmb decided when an agent tried to use a tool.',
    guides: [
      {
        name: 'Find a run',
        steps: [
          'Press [Search] and type part of a task, a branch, a model or a role.',
          'Press [Show more] under the list to see the next runs. The line above the list says how many there are.',
          'Read [Outcome] to see how the run ended.',
          'Press the name under [Task] to open the task it was for.',
        ],
      },
      {
        name: 'Filter and sort',
        steps: [
          'Press [Kind] above the list and pick [Agent run], [Check] or [Remote check].',
          'Press [Role], [Outcome] or [Host] to narrow the list more.',
          'To choose a model, press the button that says [All models], then point at one of its icons and pick from the list.',
          'Press a column name, such as [Started], to sort by it.',
          'Press [Clear filters] to see every run again.',
        ],
      },
      {
        name: 'See why a check failed',
        steps: [
          'Press [Kind] and pick [Check], then press [Outcome] and pick the failed ones.',
          'Press the name under [Task], then open the failed check on that page to read its output.',
          'For a check that failed on GitHub, press [Kind] and pick [Remote check], then press its name under [Task].',
          'Press [Ended as] to see only the ones that ended in one way.',
        ],
      },
      {
        name: 'Add up tokens',
        steps: [
          'Filter the list to the runs you care about.',
          'Scroll to [Per Session] or [Per Day]. Both count only the runs your filters leave.',
          'Read [Unmeasured] for runs whose tokens are not known.',
        ],
      },
      {
        name: 'See why something was refused',
        steps: ['Scroll to [Gate Decisions].', 'Press [Search] above that table and type part of what you look for.', 'Read [Decision] and [Reason].'],
      },
      pinGuide('a run'),
    ],
  },
  insights: {
    intro: 'This page draws charts of how the work went over the days you choose.',
    guides: [
      {
        name: 'Open a section',
        steps: [
          'Move the pointer to the left edge of the window. A bar of sections slides in. On a narrow screen it is a row above the charts.',
          'Press a section, such as [Summary] or [Quality]. Your dates and filters stay the same.',
        ],
      },
      {
        name: 'Choose the days',
        steps: [
          'Press the period button, the first one above the charts. It shows the days in use and opens a calendar.',
          'Press [Days], [Week], [Month] or [Quarter] and pick a range, such as [Last week] or [Last month].',
          'Or pick your own days: press the first day, then the last day. Press a day inside a marked range to shorten it to that day, or press its first or last day to clear it. Press a day outside it, or choose another range, to add a second period.',
          'To change to other days, first press the cross at the end of the row of the old ones. Then pick the new ones.',
          'Press [Save]. The charts keep the old days until you do.',
        ],
      },
      {
        name: 'Compare periods',
        steps: [
          'Open [Summary] and press [Compare Periods] under the figures.',
          'To choose the periods yourself, press the period button. The calendar lists each period with its number and its days.',
          `Press a day outside a marked range to start another period, then press its last day. ${MAX_PERIODS} is the most.`,
          'To use a ready-made range instead, press [Days], [Week], [Month] or [Quarter] and pick one, or press [All time]. It is added as the next period.',
          `To drop a period, press the cross at the end of its row. The numbers close up. With ${MAX_PERIODS} in the list, drop one before you add another.`,
          'Press [Save]. Every other period is measured against Period 1, the first in the list.',
          'Read each change in the table. An arrow and a word say what went up or down. No clear difference means it is too close or too little to tell.',
        ],
      },
      {
        name: 'Switch between tokens and money',
        steps: ['Press the button that says [Tokens] or [Amount], beside the period button.', 'Pick the other one. The charts of what the work used change with it.'],
      },
      {
        name: 'Filter the charts',
        steps: [
          'Press [Role] and tick the kinds of agent you want.',
          'To choose a model, press the button that says [All models], then point at one of its icons and pick from the list.',
          'In the list of models, [No model recorded] counts the runs and main sessions whose record names no model. The number beside it is how many. Point at it to see how many of each.',
          'Press [Clear filters] to go back to everything.',
        ],
      },
      {
        name: 'See the numbers in a chart',
        steps: ['Point at a bar, a line or a dot to read its numbers.', 'Press the three dots at the top right of a card.', 'Press [View as table] for every number, or [Download CSV] to keep them.'],
      },
      {
        name: 'Summary: how did it go?',
        steps: ['Open [Summary] and read the figure on each tile.', 'Read the line under a figure for how much it rests on. If it says too few to compare, do not lean on it.', 'Press the name of a tile to open the chart behind it.'],
      },
      {
        name: 'Work mix: what used the most?',
        steps: [
          'Open [Work mix] and look at [Output tokens by label]. A bigger tile used more.',
          'Press a tile to see its issues.',
          'Look at [Issues that used the most] and [Most expensive tasks] for the biggest ones.',
        ],
      },
      {
        name: 'Models: which model does what?',
        steps: [
          'Open [Models] and press [Family] or [Vendor] to choose how the first chart groups models.',
          'Press [Runs] or [Output tokens] beside it to choose what the shares are of.',
          'Look at [Output tokens per run by model] and [Run time by model]. The line in each box is the middle run.',
          'Look at [Average and median by model] for the same as numbers.',
        ],
      },
      {
        name: 'Cost: what did it cost?',
        steps: [
          'Open [Cost] and look at [Cost per million tokens] to compare the price of models.',
          'On [Amount per task], press [Type], [Area] or [Model] to choose how tasks are grouped.',
          'Read the note under each card. It says how many runs have a known price.',
        ],
      },
      {
        name: 'Hosts: which coding tool does best?',
        steps: [
          'Open [Hosts]. A host is the coding tool the agents ran in.',
          'Look at [Share of runs by host] to see which one is used most.',
          'Look at [First-time pass rate by host] to see whose work passed its checks at the first try.',
        ],
      },
      {
        name: 'Prompts: did a new version help?',
        steps: [
          'Open [Prompts]. Each point is a version of tmb, oldest first.',
          'Look at [First-time pass rate by version]. Higher is better.',
          'Read the words under each chart. They say whether a version differs from the one before it.',
        ],
      },
      {
        name: 'Quality: where does work fail?',
        steps: [
          'Open [Quality] and look at [How work held up] for how often work passed at the first try.',
          'Look at [Why tasks were reopened] and [Why branch reviews fail] for the causes.',
          'On [Failed remote checks], the top figure is how many passed branch reviews had a check fail on the commit they reviewed.',
          'On the same card, press [Passed our review] to see what our own review missed. The card lists each pull request that got past it.',
          'In [Tasks with the most runs], press a name to open the task.',
        ],
      },
      {
        name: 'Flow: how fast does work move?',
        steps: [
          'Open [Flow] and look at [Waiting on the Human] for what waits on you now.',
          'Look at [Backlog trend] to see whether issues are closed as fast as they are opened. Press [By milestone] to see each milestone apart.',
          'Pick a [Milestone] above [Milestone burn-up] to see how close it is to done.',
        ],
      },
    ],
  },
  code: {
    intro: 'The Code Graph shows the files and functions of this project and which ones use each other.',
    guides: [
      {
        name: 'Make or update the graph',
        steps: [
          'If you see a card for each repo, find the one you want.',
          'Press [Index] if it has no graph yet, or [Re-index] on its card to update the one it has.',
          'Press [Index all repos] to do every repo at once.',
          'Wait until it says it is done. If it fails, read the reason and press [Retry].',
        ],
      },
      {
        name: 'Browse the code',
        steps: [
          'If you see a card for each repo, press one to open it.',
          'Press a folder in the tree on the left, or a name in the list, to open it.',
          'Press [Treemap] to see the folder as tiles, where a bigger tile holds more functions. Press [List] to go back.',
          'Press a part of the path at the top to go back up.',
        ],
      },
      {
        name: 'Find a function',
        steps: ['Press [Search] at the top right and type part of its name.', 'Press the function in the list that appears.', 'Read [Callers and calls]: what uses it is on the left, what it uses is on the right.', 'Press any of them to open it.'],
      },
      {
        name: 'See which files depend on a file',
        steps: [
          'Scroll to [Dependency graph].',
          'Press [Search] on it, type the name of a file and press Enter.',
          'Read [Used by] for the files that need it, and [Uses] for the files it needs.',
          'Press [2 hops] to see one step further, or [1 hop] to go back.',
        ],
      },
      {
        name: 'See the database tables',
        steps: [
          'Press [Databases] at the top of the page.',
          'If there is a list, press the name of a database.',
          'Press [Zoom in], [Zoom out] or [Fit width] to change the size of the diagram.',
          'Under [Mermaid], press the copy icon to copy the diagram as text.',
        ],
      },
    ],
  },
};

export const DETAIL_PAGE: Record<'issue' | 'task', string> = { issue: 'Issue Detail', task: 'Task Detail' };

export const PAGE_NAME: Record<HelpKey, string> = {
  overview: 'Overview',
  issues: 'Issues',
  milestones: 'Milestones',
  labels: 'Labels',
  types: 'Types',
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
