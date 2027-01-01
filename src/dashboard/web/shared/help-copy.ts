import { MAX_PERIODS } from '../../../compare-periods.ts';

export type HelpKey = 'overview' | 'live' | 'issues' | 'milestones' | 'labels' | 'types' | 'sync' | 'tasks' | 'runs' | 'insights' | 'code' | 'issue' | 'task' | 'pulls' | 'pull' | 'messages';

/** One step of a page's product tour, for a feature that is tmb's own or hard to find, never a common pattern. */
export interface HelpStep {
  /** The `data-tour` value of the control the step points at. */
  target: string;
  title: string;
  /** A sentence or two. A name in square brackets is a control's, in the words the page shows on it. */
  text: string;
}

/** What an area and a concept are, as the Code Graph's legend and its tour both say it. */
export const AREA_MEANING = 'A part of the project and its files.';
export const CONCEPT_MEANING = 'One thing the code does: a flow (steps in order) or a rule (what always holds).';
/** A meaning in the middle of a sentence. */
const meaning = (sentence: string) => `${sentence[0]!.toLowerCase()}${sentence.slice(1, -1)}`;

/** What a planner is, beside each field that names one and over the list of conversations. */
export const PLANNER_MEANING = 'The planner is the main agent on your machine, the one you talk to. Its name here is the name of that conversation in your app.';
export const CONVERSATION_MEANING = 'Each is a conversation with a planner, the main agent you talk to';

export type StepPart = { text: string; control: boolean };

/** A step's text in order, each control's name apart and without its brackets. */
export function stepParts(step: string): StepPart[] {
  return step
    .split(/(\[[^\]]+\])/)
    .filter((part) => part !== '')
    .map((part) => (part.startsWith('[') ? { text: part.slice(1, -1), control: true } : { text: part, control: false }));
}

/** The Trajectory pages' names, in the order the side navigation lists them. */
export const TRAJECTORY_PAGE_NAME = { issues: 'Issues', pulls: 'Pull Requests', tasks: 'Tasks', runs: 'Runs & Gates' } as const;
export type TrajectoryPage = keyof typeof TRAJECTORY_PAGE_NAME;

const listed = (names: readonly string[]) => `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** The step, on one Trajectory page, for the side navigation that opens the others. */
const trajectoryStep = (page: TrajectoryPage): HelpStep => ({
  target: 'sections-dock',
  title: 'More pages',
  text: `This side navigation opens ${listed(
    Object.entries(TRAJECTORY_PAGE_NAME).flatMap(([key, name]) => (key === page ? [] : [`[${name}]`])),
  )}. When it is hidden, move the pointer to the left edge of the window to bring it out.`,
});

const TASK_USE = 'the agent runs on a task and every review that covered it; what the planner used is not in them. A review covering several tasks is counted in each of them, so their totals add up to more than was used.';
/** Why no figure of a task, a pull request or an issue holds the planner's own use, and where that is. */
export const PLANNING_APART = `What the planner used is not in them: it stands with its conversation, under Conversations on ${TRAJECTORY_PAGE_NAME.runs}, as the record cannot split a conversation over its tasks.`;

/** The pages with no product tour of their own: the cards the Manage drawer shows over the Issues page, and one milestone's page. */
type UntouredPage = 'milestones' | 'labels' | 'types' | 'sync';

/** Each page's product tour, in the order its steps are shown. */
export const HELP: Record<Exclude<HelpKey, UntouredPage>, readonly HelpStep[]> = {
  overview: [
    {
      target: 'page-dock',
      title: 'Page dock',
      text: 'This dock opens the other pages. When it is hidden, move the pointer to the bottom edge of the window to bring it out, or open the Theme menu and set [Docks] to [Always shown].',
    },
    { target: 'needs-attention', title: 'What needs you', text: '[Needs Attention] says what went wrong and who can resolve it.' },
    { target: 'live-activity', title: 'Who is working', text: '[Live Activity] lists the agents, those still running first. Press the name beside an agent to open the task or the issue it works on.' },
  ],
  live: [
    { target: 'live-conversations', title: 'Work in progress now', text: '[Conversations] shows each live conversation with its host and the agents running under it: live means its connection to tmb is open on this machine, marked [Connected], or, for a host that cannot tell that, an event in the record lately, marked [Recent event]; an open conversation that is neither is under [Not live], and agents that work in a session of their own have a group of their own. An agent past its usual time that has gone quiet reads "No event for" and the minutes, not "Running".' },
  ],
  issues: [
    { target: 'issue-tabs', title: 'Issues in progress', text: 'The [Active] tab holds the open issues someone is working on now, in progress or in review.' },
    {
      target: 'select-issues',
      title: 'Change several issues',
      text: 'Press this checkbox to select issues, change or pin them together, then save with the check mark beside it. The pinned ones stay above the list for everyone who opens this dashboard, up to three in each repo.',
    },
    { target: 'manage-issues', title: 'Issue lists and sync', text: '[Manage] opens four cards in a drawer: [Milestones], [Labels] and [Types], the lists an issue takes its own from, and [Sync], which says what tmb sends to GitHub.' },
    trajectoryStep('issues'),
  ],
  issue: [
    { target: 'section-Comments', title: 'What was said', text: 'Press a line under [Comments] to open it. [Expand all] opens every one.' },
    { target: 'record-as', title: 'Note or decision', text: 'Pick [Decision] for something the work must follow, or [Note] for anything else. The planner reads both the next time it looks at this issue.' },
    { target: 'earlier-decision', title: 'Earlier decisions', text: 'An [Earlier decision] still counts unless a later one says it replaces it.' },
    { target: 'section-Tasks', title: 'What was done', text: `A line under [Tasks] says what a task took and which pull request it is in; open it to see its [${TRAJECTORY_PAGE_NAME.runs}]. The total beside the heading counts a review of several tasks once, and what the planner used is not in it.` },
    { target: 'changed-on-remote', title: 'Changed on GitHub', text: 'This icon after a name means that it is changed on GitHub, where the issue comes from. Press the icon to change it there.' },
  ],
  pulls: [
    { target: 'filter-linked_to', title: 'What it belongs to', text: '[Linked to] tells apart the pull requests of a task, those of an issue, and those not read yet. [Nothing] finds the ones tied to no work in this record.' },
    { target: 'filter-failed_check', title: 'Failed checks', text: '[Has a failed check] finds every pull request a check failed on, even when the check passed later.' },
    trajectoryStep('pulls'),
  ],
  pull: [
    { target: 'section-Tasks', title: 'The work in it', text: `A line under [Tasks] says what a task took and which issue it is for; open it, or press [Expand all], to see its [${TRAJECTORY_PAGE_NAME.runs}]. The figures are those of the agent runs: what the planner used stays with its conversation, as the record cannot split that over tasks.` },
    { target: 'section-Failed Checks', title: 'What failed on GitHub', text: '[Failed Checks] lists every check that failed on this pull request, with the commit it ran on and the tasks it may come from.' },
    { target: 'section-Issues', title: 'The issues it is for', text: '[Closes] lists the issues this pull request closes, and says where the rest of their tasks ship.' },
  ],
  tasks: [
    { target: 'task-tokens', title: 'What a task used', text: `The tokens and the amount add up ${TASK_USE}` },
    { target: 'filter-remote_check', title: 'Failed checks on GitHub', text: '[Remote check] finds the tasks tied to a check that failed on GitHub.' },
    {
      target: 'select-tasks',
      title: 'Pin several tasks',
      text: 'Press this checkbox to select tasks and pin or unpin them together, then save with the check mark beside it. The pinned ones stay above the list for everyone who opens this dashboard, up to three in each repo.',
    },
    trajectoryStep('tasks'),
  ],
  task: [
    { target: 'task-tokens', title: 'What this task used', text: `The tokens and the amount add up ${TASK_USE}` },
    { target: 'section-Spec', title: 'What was asked', text: '[Spec] is what the agent was asked to do; press its line to read it. To change it, ask the planner: a task cannot be edited here.' },
    { target: 'section-Timeline', title: 'What happened', text: `Press a line under [${TRAJECTORY_PAGE_NAME.runs}] to open it, or [Expand all] to open every one. A [Check run] shows each command and its output, and a review shows its findings.` },
  ],
  runs: [
    { target: 'run-tabs', title: 'Three kinds of run', text: 'These tabs tell apart the [Agent runs], the [Checks] on this computer and the failed [Remote checks] on GitHub.' },
    {
      target: 'select-runs',
      title: 'Pin several runs',
      text: 'Press this checkbox to select runs and checks, pin or unpin them together, then save with the check mark beside it. The pinned ones stay above the list for everyone who opens this dashboard, up to three in each repo.',
    },
    { target: 'run-lists', title: 'Totals', text: '[Conversations] and [Days] add up only the runs your filters leave, and the arrow before a conversation shows each of its sessions. [Unmeasured] counts the runs whose tokens are not known.' },
    { target: 'run-lists', title: 'What tmb allowed', text: '[Gate Decisions] shows what tmb decided when an agent tried to use a tool, and the reason.' },
    trajectoryStep('runs'),
  ],
  messages: [
    { target: 'message-all', title: 'Tell every bro', text: '[Message all bros] sends one message to every open bro, a conversation with a planner, and to each that opens while it is active. Open it to see who has read it, to [Replace] it or to [End] it.' },
    { target: 'message-threads', title: 'What bros tell each other', text: 'Under [Between bros], each entry is a notice, or a request with its answers, with its state and the bros in it. Press one to read it from the first message on.' },
    { target: 'filter-state', title: 'Where a request stands', text: '[State] tells apart the requests that are [Not claimed], those a bro has [Claimed], and those that are [Done].' },
    { target: 'open-thread', title: 'A record to read', text: 'Under each message stands who read it, who has not and when they will, and between the messages who claimed the request or handed it on. Nothing here waits for you.' },
  ],
  insights: [
    { target: 'sections-dock', title: 'Sections dock', text: 'This dock opens the other sections of Insights. When it is hidden, move the pointer to the left edge of the window to bring it out.' },
    {
      target: 'page-dock',
      title: 'Page dock',
      text: 'This dock opens the other pages. When it is hidden, move the pointer to the bottom edge of the window, or open the Theme menu and set [Docks] to [Always shown] to keep both docks out.',
    },
    { target: 'menu-Period', title: 'Days on the charts', text: 'This button opens a calendar. Its presets are under [Days], [Week], [Month] and [Quarter], with [All time] at the bottom, and Summary compares the days you pick with as many right before them.' },
    {
      target: 'period-line',
      title: 'Compare periods',
      text: `You can compare up to ${MAX_PERIODS} periods, and this line says which ones the charts show. In the calendar, press two days to mark a range, then a day outside a marked range to start another; each one is measured against Period 1.`,
    },
    {
      target: 'menu-Model',
      title: 'Models, tokens and money',
      text: 'The Model menu, which says [All models], filters the charts by vendor, family, model, model ID or effort. On Cost, the Measure menu beside it switches the charts between [Tokens] and [Amount], what the tokens come to at list prices, not what was paid.',
    },
  ],
  code: [
    { target: 'code-graph', title: 'Go from areas to functions', text: `The page opens on the [Area Graph] of the areas, each ${meaning(AREA_MEANING)}. Open one to see the areas it is [Used by], those it [Uses], and its concepts, each ${meaning(CONCEPT_MEANING)}.` },
    { target: 'graph-path', title: 'See where you are', text: 'Each step you take is added to the path after [Code Graph], and a file or a function opens its [Dependency Graph]. Press a part of the path to go back there.' },
    { target: 'search-Search for an area, concept, or function', title: 'Search by topic', text: 'Type a topic, such as sync, to find the [Concepts] and [Areas] about it, then the [Code] named by it.' },
    { target: 'part-Files', title: 'Browse files and databases', text: '[Files] lists the folders and finds a directory or a file by its name, and [Treemap] shows a folder as tiles, where a bigger tile holds more functions. [Databases] draws the tables of each database as a diagram.' },
    { target: 'index', title: 'Make the Code Graph', text: 'Press [Index] to make the graph of a repo, or [Re-index] to update it.' },
  ],
};

export const DETAIL_PAGE: Record<'issue' | 'task' | 'pull', string> = { issue: 'Issue Detail', task: 'Task Detail', pull: 'Pull Request Detail' };

export const PAGE_NAME: Record<HelpKey, string> = {
  overview: 'Overview',
  live: 'Live',
  messages: 'Messages',
  ...TRAJECTORY_PAGE_NAME,
  milestones: 'Milestones',
  labels: 'Labels',
  types: 'Types',
  sync: 'Sync',
  insights: 'Insights',
  code: 'Code Graph',
  ...DETAIL_PAGE,
};

export function helpKey(tab: string, id: string | undefined): HelpKey {
  if (id && tab === 'issues') return 'issue';
  if (id && tab === 'tasks') return 'task';
  if (id && tab === 'pulls') return 'pull';
  return tab in PAGE_NAME && !(tab in DETAIL_PAGE) ? (tab as HelpKey) : 'overview';
}

/** The tour the address's page has: the Issues page's under the Manage drawer, and none on one milestone's page. */
export function tourAt(tab: string, id: string | undefined): readonly HelpStep[] | null {
  const key = helpKey(tab, id);
  if (key in HELP) return HELP[key as keyof typeof HELP];
  return id ? null : HELP.issues;
}
