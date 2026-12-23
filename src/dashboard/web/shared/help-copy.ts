import { MAX_PERIODS } from '../../../compare-periods.ts';

export type HelpKey = 'overview' | 'issues' | 'milestones' | 'labels' | 'types' | 'tasks' | 'runs' | 'insights' | 'code' | 'issue' | 'task';

export interface HelpEntry {
  /** One sentence: what the page, or the word, is. */
  intro: string;
  /** One step for each feature that is tmb's own or hard to find, in a sentence or two, never a common pattern. A name in square brackets is a control's, in the words the page shows on it. */
  steps?: readonly string[];
}

export type StepPart = { text: string; control: boolean };

/** A step's text in order, each control's name apart and without its brackets. */
export function stepParts(step: string): StepPart[] {
  return step
    .split(/(\[[^\]]+\])/)
    .filter((part) => part !== '')
    .map((part) => (part.startsWith('[') ? { text: part.slice(1, -1), control: true } : { text: part, control: false }));
}

const pinStep = (what: string) => `Press the pin icon at the start of a row to keep ${what} under [Pinned], above the list. You can pin up to three in each repo, and everyone who opens this dashboard sees them.`;

export const HELP: Record<HelpKey, Required<HelpEntry>> = {
  overview: {
    intro: 'This page shows what is open, what is running and what needs you in this project.',
    steps: [
      'Move the pointer to the bottom edge of the window to bring out the page dock. To keep it shown, open the Theme menu and set [Docks] to [Always shown].',
      '[Needs Attention] says what went wrong and who can resolve it.',
      '[Live Activity] lists the agents, those still running first. Press the name beside an agent to open the task or the feature branch it works on.',
    ],
  },
  issues: {
    intro: 'This page lists the issues of this project: the pieces of work that were asked for.',
    steps: [
      'The [Active] tab holds the open issues someone is working on now, in progress or in review.',
      pinStep('an issue'),
      '[Labels], [Types] and [Milestones] above the list open pages that the page dock does not show.',
    ],
  },
  issue: {
    intro: 'This page shows one issue: what was asked, what was said and decided since, and the work done for it.',
    steps: [
      'Beside [Record as], pick [Decision] for something the work must follow, or [Note] for anything else. The planner reads both the next time it looks at this issue.',
      'An [Earlier decision] still counts unless a later one says it replaces it.',
      '[Development] in the side column lists the tasks and the pull requests that agents made for this issue.',
      'If a name in the side column has no [Edit], the issue comes from GitHub. Press the link under that name to change it there.',
    ],
  },
  milestones: {
    intro: 'This page shows the milestones of this project, each a group of issues to finish together, and how far each one is.',
    steps: [
      'To make a milestone, type a new name as the [Milestone] of an issue and save the issue. The milestone then shows here.',
    ],
  },
  labels: {
    intro: 'This page shows the labels that issues in this project can have, in groups, with how many open issues have each.',
    steps: [
      'Your changes wait in a bar at the bottom of the page until you press [Save]. Issues that already have a label keep it.',
      'A label marked [From the code graph] is named after a part of the code, so it has no [Edit].',
      "[Back to tmb's defaults] removes the project's own labels and brings back the ones tmb comes with. If the remote has issue lists of its own, the next session start asks again which to use, the remote's or tmb's.",
    ],
  },
  types: {
    intro: 'This page shows the types that issues in this project can have, such as a bug or a feature, with how many open issues have each.',
    steps: [
      'Your changes wait in a bar at the bottom of the page until you press [Save]. Issues that already have a type keep it.',
      "[Back to tmb's defaults] removes the project's own types and brings back the ones tmb comes with.",
    ],
  },
  tasks: {
    intro: 'This page lists the tasks of every issue: the pieces of work that agents pick up and finish.',
    steps: [
      '[Tokens] and [Amount] add up the work on a task, its reviews and the reviews of its whole feature branch. A branch review is counted in each task of its branch, so the tasks of a branch add up to more than the branch used.',
      '[Remote check] finds the tasks tied to a check that failed on GitHub.',
      pinStep('a task'),
    ],
  },
  task: {
    intro: 'This page shows one task: what the agent was asked to do, and everything that happened while it was done.',
    steps: [
      '[Spec] is what the agent was asked to do. To change it, ask the planner: a task cannot be edited here.',
      'Press a line under [Timeline] to open it. A [Check run] shows each command and its output, and a review shows its findings.',
      'The tokens and the amount under the title add up the work on this task, its reviews and the reviews of its whole feature branch. A branch review is counted in each task of its branch, so the tasks of a branch add up to more than the branch used.',
    ],
  },
  runs: {
    intro: 'This page lists each time an agent worked or a check ran, and what tmb decided when an agent tried to use a tool.',
    steps: [
      '[Kind] tells apart an [Agent run], a [Check] on this computer and a [Remote check] on GitHub.',
      '[Per Session] and [Per Day] add up only the runs your filters leave. [Unmeasured] counts the runs whose tokens are not known.',
      '[Gate Decisions] shows what tmb decided when an agent tried to use a tool, and the reason.',
      pinStep('a run'),
    ],
  },
  insights: {
    intro: 'This page draws charts of how the work went over the days you choose.',
    steps: [
      'Move the pointer to the bottom edge of the window for the page dock, or to the left edge for the sections dock. To keep both shown, open the Theme menu and set [Docks] to [Always shown].',
      'The period button, the first one above the charts, opens a calendar. Its presets are under [Days], [Week], [Month] and [Quarter], with [All time] at the bottom.',
      `You can compare up to ${MAX_PERIODS} periods: press a day outside a marked range to start another. Each one is measured against Period 1.`,
      'The Measure menu, beside the period button, switches the charts between [Tokens] and [Amount], the cost in money. The Model menu, which says [All models], filters them by vendor, family, model or effort.',
    ],
  },
  code: {
    intro: 'The Code Graph shows the files and functions of this project and which ones use each other.',
    steps: [
      'Press [Index] to make the graph of a repo, or [Re-index] to update it.',
      '[Treemap] shows a folder as tiles, where a bigger tile holds more functions.',
      'Open a function to see its [Callers and calls]: what uses it is on the left, what it uses is on the right.',
      '[Dependency graph] takes one file and shows the files that need it under [Used by], and the files it needs under [Uses].',
      '[Databases] at the top of the page draws the tables of each database as a diagram.',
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
