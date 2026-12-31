// The Insights page's sections, each at an address of its own, with its icon and the cards it
// holds. A card stands on exactly one section.
import { MeterIcon, ShieldCheckIcon, TableIcon, WorkflowIcon } from '@primer/octicons-react';
import { CircleDollarSign } from 'lucide-react';

export const INSIGHT_SECTIONS = [
  { key: 'summary', title: 'Summary', icon: MeterIcon, cards: ['signals', 'compare-periods'] },
  { key: 'quality', title: 'Quality', icon: ShieldCheckIcon, cards: ['first-checks', 'rework-rates', 'remote-failures', 'reopen-causes', 'review-failures', 'failing-checks', 'stop-causes', 'rerun-tasks', 'stopped-runs'] },
  { key: 'flow', title: 'Flow', icon: WorkflowIcon, cards: ['lead-time', 'waiting', 'slowest-checks', 'closed-tasks', 'backlog', 'burn-up', 'status-today'] },
  { key: 'cost', title: 'Cost', icon: CircleDollarSign, cards: ['usage-over-time', 'amount-per-pull-request', 'amount-per-task', 'expensive-tasks', 'rework-amount'] },
  { key: 'explore', title: 'Explore', icon: TableIcon, cards: ['pivot'] },
] as const;

export type InsightSection = (typeof INSIGHT_SECTIONS)[number];
export type InsightSectionKey = InsightSection['key'];
export type InsightCardKey = InsightSection['cards'][number];

/** The card a link opens by a key no card has now: the first of each section the page had before it was split, and what answers a removed card's question, or the first card of its section where none does. */
export const OLD_CARD: Readonly<Record<string, InsightCardKey>> = {
  tokens: 'usage-over-time',
  time: 'pivot',
  throughput: 'closed-tasks',
  tools: 'pivot',
  outcomes: 'stop-causes',
  quality: 'first-checks',
  flow: 'lead-time',
  checks: 'slowest-checks',
  'change-impact': 'pivot',
  'headline-measures': 'signals',
  'label-tokens': 'pivot',
  'type-tokens': 'pivot',
  'role-tokens': 'pivot',
  'area-by-type': 'pivot',
  'top-issues': 'expensive-tasks',
  'issue-tokens': 'amount-per-task',
  'model-share': 'pivot',
  'model-changes': 'pivot',
  'model-tokens': 'pivot',
  'model-durations': 'pivot',
  'model-averages': 'pivot',
  'output-tokens': 'usage-over-time',
  'input-tokens': 'usage-over-time',
  'cache-read-tokens': 'usage-over-time',
  'cache-write-tokens': 'usage-over-time',
  'task-tokens': 'expensive-tasks',
  'run-duration': 'pivot',
  'tool-calls-per-run': 'pivot',
  'output-tokens-per-run': 'pivot',
  'cache-hit-share': 'pivot',
  'calls-per-tool': 'pivot',
  'cost-per-million': 'pivot',
  'task-tokens-amount': 'expensive-tasks',
  'role-amount': 'pivot',
  'host-share': 'pivot',
  'host-tokens': 'pivot',
  'host-durations': 'pivot',
  'host-pass-rate': 'first-checks',
  'task-runs': 'rerun-tasks',
  'reviews-passed': 'rework-rates',
  'pass-rates': 'rework-rates',
  'review-attempts': 'rework-rates',
  'run-outcomes': 'stop-causes',
  'gate-refusals': 'first-checks',
  'closes-per-day': 'backlog',
  'run-hours': 'lead-time',
};

/** The sections the page no longer has, which broke usage down as Explore's pivot does. */
const OLD_SECTIONS: ReadonlySet<string> = new Set(['work-mix', 'models', 'hosts']);

const holds = (section: InsightSection, card: string) => (section.cards as readonly string[]).includes(card);

/** The section that holds `card`. */
export const sectionOfCard = (card: InsightCardKey): InsightSection => INSIGHT_SECTIONS.find((s) => holds(s, card))!;

/** The card the address's `section` parameter names, by its own key or by an old one; null for neither. */
export function linkedCard(param: string | null): InsightCardKey | null {
  if (param === null) return null;
  if (INSIGHT_SECTIONS.some((s) => holds(s, param))) return param as InsightCardKey;
  return Object.hasOwn(OLD_CARD, param) ? OLD_CARD[param]! : null;
}

/** The section to open for the address's path and `section` parameter: the one the path names, unless the link's card has since gone and what stands for it is elsewhere; for a path of a section since gone, or none, the linked card's; else Explore for the former, and Summary. */
export function openSection(path: string | undefined, param: string | null): InsightSection {
  const card = linkedCard(param);
  const named = INSIGHT_SECTIONS.find((s) => s.key === path);
  if (named !== undefined && (card === null || card === param)) return named;
  if (card !== null) return sectionOfCard(card);
  return path !== undefined && OLD_SECTIONS.has(path) ? sectionOfCard('pivot') : INSIGHT_SECTIONS[0];
}

export const sectionPath = (key: InsightSectionKey) => `insights/${key}`;
