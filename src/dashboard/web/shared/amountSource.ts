// The words that say where an amount comes from. The reads carry the source the engine named; these only write it.
import type { AmountSource, ShownAmount, TaskAmountTotal, UsageAmount } from '../api/index.ts';
import { PLANNING_APART } from './help-copy.ts';

/** The short form of an estimate, after its figure. */
export const ESTIMATE_MARK = 'est.';
export const REPORTED_BY_VENDOR = 'reported by the vendor';

/** What an amount is and what the three sources mean, as a table's Amount column explains them. */
export const AMOUNT_SOURCES_HELP = `It is a value at list prices, not what was paid. An amount is computed when the run was billed by the token, an estimate, marked "${ESTIMATE_MARK}", when it was on a subscription or its billing is not known, and marked "${REPORTED_BY_VENDOR}" when the figure is the vendor's own.`;

const AT_LIST_PRICES: Record<AmountSource, string> = {
  computed: "Computed: these tokens at the vendor's list prices.",
  estimate: "An estimate: these tokens at the vendor's list prices.",
};
const BILLING_WORDS: Record<NonNullable<ShownAmount['billing']>, string> = {
  subscription: 'The run was on a subscription, so this is not what was paid.',
  api: 'The run was billed by the token.',
  local: 'The model ran on a local server.',
  custom_endpoint: 'The run went to a custom endpoint, so how it was billed is not known.',
};
const billingWords = (billing: ShownAmount['billing']) => (billing === null ? 'How this run was billed is not known.' : BILLING_WORDS[billing]);

/** Where a run's figure comes from, in full; null when it has none. */
export function runSourceWords({ source, billing, vendorReported }: ShownAmount): string | null {
  if (source !== null) return `${AT_LIST_PRICES[source]} ${billingWords(billing)}`;
  return vendorReported === null ? null : `This figure is ${REPORTED_BY_VENDOR}; tmb has none of its own for this run.`;
}

/** What the tokens and the amount of a task, of a pull request or of an issue cover: beside them in short, and in full on its hover and in the help. */
export const AGENT_RUNS_ONLY = 'agent runs only';
export const AGENT_RUNS_ONLY_HELP = `These are the figures of the agent runs alone. ${PLANNING_APART}`;

type Summed = Pick<TaskAmountTotal, 'priced' | 'estimates'> & Partial<Pick<UsageAmount, 'pricedConversations' | 'estimatedConversations'>>;

/** How many of the runs and conversations a sum adds up are estimates. */
export const estimatesIn = ({ estimates, estimatedConversations = 0 }: Summed) => estimates + estimatedConversations;

/** Whether a sum is an estimate, and how many of what it adds up are; null when none is. */
export function sumSourceWords(sum: Summed): string | null {
  const count = estimatesIn(sum);
  if (count === 0) return null;
  const { priced, estimates, pricedConversations = 0, estimatedConversations = 0 } = sum;
  const part = (of: number, whole: number, noun: string) => (whole === 0 ? [] : [`${of.toLocaleString('en-US')} of ${whole.toLocaleString('en-US')} priced ${whole === 1 ? noun : `${noun}s`}`]);
  return `An estimate at list prices, not what was paid: ${[...part(estimates, priced, 'run'), ...part(estimatedConversations, pricedConversations, 'conversation')].join(' and ')} ${count === 1 ? 'is an estimate' : 'are estimates'}`;
}
