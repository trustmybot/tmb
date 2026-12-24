import { MAX_PERIODS } from '../../../compare-periods.ts';

export type HelpKey = 'overview' | 'live' | 'issues' | 'milestones' | 'labels' | 'types' | 'tasks' | 'runs' | 'insights' | 'code' | 'issue' | 'task' | 'pulls' | 'pull';

/** One step of a page's product tour, for a feature that is tmb's own or hard to find, never a common pattern. */
export interface HelpStep {
  /** The `data-tour` value of the control the step points at. */
  target: string;
  title: string;
  /** A sentence or two. A name in square brackets is a control's, in the words the page shows on it. */
  text: string;
}

export type StepPart = { text: string; control: boolean };

/** A step's text in order, each control's name apart and without its brackets. */
export function stepParts(step: string): StepPart[] {
  return step
    .split(/(\[[^\]]+\])/)
    .filter((part) => part !== '')
    .map((part) => (part.startsWith('[') ? { text: part.slice(1, -1), control: true } : { text: part, control: false }));
}

const pinStep = (what: string): HelpStep => ({
  target: 'pin',
  title: `Pin ${what}`,
  text: `Press this pin icon to keep ${what} under [Pinned], above the list. You can pin up to three in each repo, and everyone who opens this dashboard sees them.`,
});

/** The Trajectory pages' names, in the order the side navigation lists them. */
export const TRAJECTORY_PAGE_NAME = { issues: 'Issues', pulls: 'Pull Requests', tasks: 'Tasks', runs: 'Runs & Gates' } as const;
export type TrajectoryPage = keyof typeof TRAJECTORY_PAGE_NAME;

const listed = (names: readonly string[]) => `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** The step, on one Trajectory page, for the side navigation that opens the other three. */
const trajectoryStep = (page: TrajectoryPage): HelpStep => ({
  target: 'sections-dock',
  title: 'More pages',
  text: `This side navigation opens ${listed(
    Object.entries(TRAJECTORY_PAGE_NAME).flatMap(([key, name]) => (key === page ? [] : [`[${name}]`])),
  )}. When it is hidden, move the pointer to the left edge of the window to bring it out.`,
});

const TASK_USE = 'the work on a task, its reviews and the reviews of its whole feature branch. A branch review is counted in each task of its branch, so the tasks of a branch add up to more than the branch used.';

/** Each page's product tour, in the order its steps are shown. */
export const HELP: Record<HelpKey, readonly HelpStep[]> = {
  overview: [
    {
      target: 'page-dock',
      title: 'Page dock',
      text: 'This dock opens the other pages. When it is hidden, move the pointer to the bottom edge of the window to bring it out, or open the Theme menu and set [Docks] to [Always shown].',
    },
    { target: 'needs-attention', title: 'What needs you', text: '[Needs Attention] says what went wrong and who can resolve it.' },
    { target: 'live-activity', title: 'Who is working', text: '[Live Activity] lists the agents, those still running first. Press the name beside an agent to open the task or the feature branch it works on.' },
  ],
  live: [
    { target: 'live-sessions', title: 'Work in progress now', text: '[Sessions] shows each live session with its host and the agents running under it: live means its connection to tmb is open on this machine, marked [Connected], or, for a host that cannot tell that, an event in the record lately, marked [Recent event]; a session with no end in the record that is neither is under [Not live]. An agent past its usual time that has gone quiet reads "No event for" and the minutes, not "Running".' },
  ],
  issues: [
    { target: 'issue-tabs', title: 'Issues in progress', text: 'The [Active] tab holds the open issues someone is working on now, in progress or in review.' },
    pinStep('an issue'),
    { target: 'manage-issues', title: 'Milestones, labels and types', text: '[Manage] opens [Milestones], [Labels] and [Types] side by side in a drawer, the lists an issue takes its milestone, labels and type from.' },
    trajectoryStep('issues'),
  ],
  issue: [
    { target: 'record-as', title: 'Note or decision', text: 'Pick [Decision] for something the work must follow, or [Note] for anything else. The planner reads both the next time it looks at this issue.' },
    { target: 'earlier-decision', title: 'Earlier decisions', text: 'An [Earlier decision] still counts unless a later one says it replaces it.' },
    { target: 'section-Development', title: 'Work on this issue', text: '[Development] lists the tasks and the pull requests that agents made for this issue.' },
    { target: 'changed-on-remote', title: 'Changed on GitHub', text: 'A name in this column with this link is changed on GitHub, where the issue comes from. Press the link to change it there.' },
  ],
  milestones: [
    { target: 'new-milestone', title: 'Make a milestone', text: 'Press [New milestone] to make one, with a due date if it has one. You can edit, close and reopen it from its row in the list.' },
    { target: 'milestones', title: 'Put issues in it', text: 'To put an issue in a milestone, edit the issue and type the name as its [Milestone]. A new name there makes a new milestone.' },
  ],
  labels: [
    { target: 'entry-buttons', title: 'Change a label', text: 'Your changes wait in a bar at the bottom of the page until you press [Save]. Issues that already have a label keep it.' },
    { target: 'graph-label', title: 'Labels from the code', text: 'A label marked [From the code graph] is named after a part of the code, so it has no [Edit].' },
    {
      target: 'reset-defaults',
      title: 'Start over',
      text: "[Back to tmb's defaults] removes the project's own labels and brings back the ones tmb comes with. If the remote has issue lists of its own, the next session start asks again which to use, the remote's or tmb's.",
    },
  ],
  types: [
    { target: 'entry-buttons', title: 'Change a type', text: 'Your changes wait in a bar at the bottom of the page until you press [Save]. Issues that already have a type keep it.' },
    { target: 'reset-defaults', title: 'Start over', text: "[Remove the project's list] removes the project's own list of types. tmb has no types of its own, so an issue takes any type again." },
  ],
  pulls: [
    { target: 'filter-linked_to', title: 'What it belongs to', text: '[Linked to] tells apart the pull requests of a task, of a feature branch, and those that only close an issue. [Nothing] finds the ones tied to no work in this record.' },
    { target: 'filter-failed_check', title: 'Failed checks', text: '[Has a failed check] finds every pull request a check failed on, even when the check passed later.' },
    trajectoryStep('pulls'),
  ],
  pull: [{ target: 'section-Failed Checks', title: 'What failed on GitHub', text: '[Failed Checks] lists every check that failed on this pull request, with the commit it ran on and the tasks it may come from.' }],
  tasks: [
    { target: 'task-tokens', title: 'What a task used', text: `[Tokens] and [Amount] add up ${TASK_USE}` },
    { target: 'filter-remote_check', title: 'Failed checks on GitHub', text: '[Remote check] finds the tasks tied to a check that failed on GitHub.' },
    pinStep('a task'),
    trajectoryStep('tasks'),
  ],
  task: [
    { target: 'task-tokens', title: 'What this task used', text: `The tokens and the amount add up ${TASK_USE}` },
    { target: 'section-Spec', title: 'What was asked', text: '[Spec] is what the agent was asked to do. To change it, ask the planner: a task cannot be edited here.' },
    { target: 'section-Timeline', title: 'What happened', text: 'Press a line under [Timeline] to open it. A [Check run] shows each command and its output, and a review shows its findings.' },
  ],
  runs: [
    { target: 'filter-kind', title: 'Three kinds of run', text: '[Kind] tells apart an [Agent run], a [Check] on this computer and a [Remote check] on GitHub.' },
    pinStep('a run'),
    { target: 'per-session', title: 'Totals', text: '[Per Session], and [Per Day] below it, add up only the runs your filters leave. [Unmeasured] counts the runs whose tokens are not known.' },
    { target: 'gate-decisions', title: 'What tmb allowed', text: '[Gate Decisions] shows what tmb decided when an agent tried to use a tool, and the reason.' },
    trajectoryStep('runs'),
  ],
  insights: [
    { target: 'sections-dock', title: 'Sections dock', text: 'This dock opens the other sections of Insights. When it is hidden, move the pointer to the left edge of the window to bring it out.' },
    {
      target: 'page-dock',
      title: 'Page dock',
      text: 'This dock opens the other pages. When it is hidden, move the pointer to the bottom edge of the window, or open the Theme menu and set [Docks] to [Always shown] to keep both docks out.',
    },
    { target: 'menu-Period', title: 'Days on the charts', text: 'This button opens a calendar. Its presets are under [Days], [Week], [Month] and [Quarter], with [All time] at the bottom.' },
    {
      target: 'period-line',
      title: 'Compare periods',
      text: `You can compare up to ${MAX_PERIODS} periods, and this line says which ones the charts show. In the calendar, press a day outside a marked range to start another; each one is measured against Period 1.`,
    },
    {
      target: 'menu-Measure',
      title: 'Tokens or money',
      text: 'This menu switches the charts between [Tokens] and [Amount], the cost in money. The Model menu, in the same row, which says [All models], filters them by vendor, family, model or effort.',
    },
  ],
  code: [
    { target: 'part-Databases', title: 'Database diagrams', text: '[Databases] draws the tables of each database as a diagram.' },
    { target: 'index', title: 'Make the Code Graph', text: 'Press [Index] to make the graph of a repo, or [Re-index] to update it.' },
    { target: 'search-Find a function by name', title: 'Follow a function', text: 'Open a function to see its [Callers and calls]: what uses it is on the left, what it uses is on the right.' },
    { target: 'folder-view', title: 'See a folder as tiles', text: '[Treemap] shows a folder as tiles, where a bigger tile holds more functions.' },
    { target: 'dependency-graph', title: 'Follow a file', text: '[Dependency graph] takes one file and shows the files that need it under [Used by], and the files it needs under [Uses].' },
  ],
};

export const DETAIL_PAGE: Record<'issue' | 'task' | 'pull', string> = { issue: 'Issue Detail', task: 'Task Detail', pull: 'Pull Request Detail' };

export const PAGE_NAME: Record<HelpKey, string> = {
  overview: 'Overview',
  live: 'Live',
  ...TRAJECTORY_PAGE_NAME,
  milestones: 'Milestones',
  labels: 'Labels',
  types: 'Types',
  insights: 'Insights',
  code: 'Code Graph',
  ...DETAIL_PAGE,
};

export function helpKey(tab: string, id: string | undefined): HelpKey {
  if (id && tab === 'issues') return 'issue';
  if (id && tab === 'tasks') return 'task';
  if (id && tab === 'pulls') return 'pull';
  return tab in HELP && !(tab in DETAIL_PAGE) ? (tab as HelpKey) : 'overview';
}
