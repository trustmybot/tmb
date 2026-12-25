// The Insights page's sections, each at an address of its own, with its icon and the cards it
// holds. A card stands on exactly one section.
import { CommandPaletteIcon, CpuIcon, MeterIcon, ServerIcon, ShieldCheckIcon, StackIcon, TableIcon, WorkflowIcon } from '@primer/octicons-react';
import { CircleDollarSign } from 'lucide-react';

export const INSIGHT_SECTIONS = [
  { key: 'summary', title: 'Summary', icon: MeterIcon, cards: ['headline-measures', 'compare-periods'] },
  { key: 'work-mix', title: 'Work mix', icon: StackIcon, cards: ['label-tokens', 'type-tokens', 'role-tokens', 'issue-tokens', 'area-by-type', 'top-issues', 'expensive-tasks'] },
  {
    key: 'models',
    title: 'Models', icon: CpuIcon,
    cards: ['model-share', 'model-changes', 'model-tokens', 'model-durations', 'model-averages', 'output-tokens', 'input-tokens', 'cache-read-tokens', 'cache-write-tokens', 'task-tokens', 'run-duration', 'tool-calls-per-run', 'output-tokens-per-run', 'cache-hit-share', 'calls-per-tool'],
  },
  {
    key: 'cost',
    title: 'Cost', icon: CircleDollarSign,
    cards: ['cost-per-million', 'task-tokens-amount', 'usage-over-time', 'amount-per-task', 'amount-per-pull-request', 'rework-amount', 'role-amount'],
  },
  { key: 'hosts', title: 'Hosts', icon: ServerIcon, cards: ['host-share', 'host-tokens', 'host-durations', 'host-pass-rate'] },
  { key: 'prompts', title: 'Prompts', icon: CommandPaletteIcon, cards: ['prompt-pass-rate', 'prompt-tokens', 'prompt-durations', 'prompt-reviews'] },
  {
    key: 'quality',
    title: 'Quality', icon: ShieldCheckIcon,
    cards: ['first-checks', 'rework-rates', 'remote-failures', 'reopen-causes', 'task-runs', 'rerun-tasks', 'review-failures', 'reviews-passed', 'pass-rates', 'review-attempts', 'failing-checks', 'run-outcomes', 'stop-causes', 'stopped-runs', 'gate-refusals'],
  },
  { key: 'flow', title: 'Flow', icon: WorkflowIcon, cards: ['closed-tasks', 'backlog', 'status-today', 'burn-up', 'closes-per-day', 'run-hours', 'slowest-checks', 'lead-time', 'waiting'] },
  { key: 'explore', title: 'Explore', icon: TableIcon, cards: ['pivot', 'change-impact'] },
] as const;

/** The cards only Compare Periods shows. */
export const COMPARE_CARDS: ReadonlySet<string> = new Set(['compare-periods', 'model-changes']);

/** The cards that draw tokens alone, of one kind or of each task, which an amount has no part for: in amounts the output tokens card stands for the kinds, and the Cost section's cards for the tasks. */
export const TOKEN_KIND_CARDS: ReadonlySet<string> = new Set(['input-tokens', 'cache-read-tokens', 'cache-write-tokens', 'task-tokens']);

export type InsightSection = (typeof INSIGHT_SECTIONS)[number];
export type InsightSectionKey = InsightSection['key'];
export type InsightCardKey = InsightSection['cards'][number];

/** The first card of each section the page had before it was split, by the key an older link names it with. */
export const OLD_SECTION_CARD: Readonly<Record<string, InsightCardKey>> = {
  tokens: 'output-tokens',
  time: 'run-duration',
  throughput: 'closed-tasks',
  tools: 'calls-per-tool',
  outcomes: 'run-outcomes',
  quality: 'first-checks',
  flow: 'lead-time',
  checks: 'slowest-checks',
};

const holds = (section: InsightSection, card: string) => (section.cards as readonly string[]).includes(card);

/** The section that holds `card`. */
export const sectionOfCard = (card: InsightCardKey): InsightSection => INSIGHT_SECTIONS.find((s) => holds(s, card))!;

/** The card the address's `section` parameter names, by its own key or by an old section's; null for neither. */
export function linkedCard(param: string | null): InsightCardKey | null {
  if (param === null) return null;
  if (INSIGHT_SECTIONS.some((s) => holds(s, param))) return param as InsightCardKey;
  return Object.hasOwn(OLD_SECTION_CARD, param) ? OLD_SECTION_CARD[param]! : null;
}

/** The section to open: the one the path names, Summary when it names an unknown one; with none in the path, the one that holds the linked card, else Summary. */
export function openSection(path: string | undefined, card: InsightCardKey | null): InsightSection {
  if (path === undefined && card !== null) return sectionOfCard(card);
  return INSIGHT_SECTIONS.find((s) => s.key === path) ?? INSIGHT_SECTIONS[0];
}

export const sectionPath = (key: InsightSectionKey) => `insights/${key}`;
