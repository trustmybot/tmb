import { AlertIcon, CheckCircleIcon } from '@primer/octicons-react';
import type { AttentionEntry } from '../../api/index.ts';
import { Badge, DeliveryLink, hrefFor, inRepo, Loading, NamedLink, NOT_IN_PULL_REQUEST, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, Box, BoxHeader, BoxRow, CounterLabel, RelativeTime } from '../../ui/index.ts';

export const NOTHING_NEEDS_ATTENTION = 'Nothing Needs Attention';

const KIND_WORD = { task: 'Task', feature: 'Delivery', issue: 'Issue' } as const;

type Cause = AttentionEntry['cause'];

/** What is wrong and who acts, as the row's second line says it; `needsYou` where the reader is the one who acts. */
export const CAUSE_LINE: Readonly<Record<Cause, { line: string; needsYou: boolean }>> = {
  task_failed: { line: 'stopped on a failure; the planner retries or drops it', needsYou: false },
  review_failed: { line: 'the review found problems; the planner has them fixed', needsYou: false },
  review_stale: { line: 'changed since its review; the planner starts a new one', needsYou: false },
  text_edited: { line: 'somebody edited your text; open the issue to choose one', needsYou: true },
  ticks_unconfirmed: { line: 'somebody ticked an outcome; open the issue to confirm it', needsYou: true },
  close_missed: { line: 'finished but still open; the planner closes it', needsYou: false },
  outcomes_unmet: { line: 'merged with outcomes not met; the planner sees to them', needsYou: false },
  outcomes_missing: { line: 'merged with no outcomes listed; the planner adds them', needsYou: false },
  decision_waits: { line: 'the planner decided for you; open the issue to check', needsYou: true },
};

/** One piece of work with every cause it is listed for, in the read's order, and the newest of their times. */
type AttentionItem = { entry: AttentionEntry; causes: Cause[]; at: string | null };

function attentionItems(entries: readonly AttentionEntry[]): AttentionItem[] {
  const items = new Map<string, AttentionItem>();
  for (const entry of entries) {
    const key = `${entry.work_kind} ${entry.work_id}`;
    const { causes, at, ...item } = items.get(key) ?? { entry, causes: [], at: null };
    const isNewer = entry.at !== null && (at === null || Date.parse(entry.at) > Date.parse(at));
    items.set(key, { ...item, causes: causes.includes(entry.cause) ? causes : [...causes, entry.cause], at: isNewer ? entry.at : at });
  }
  return [...items.values()];
}

const NAME_LINK = 'break-words font-semibold text-fg hover:text-accent';

function AttentionRow({ item: { entry, causes, at } }: { item: AttentionItem }) {
  const shown = causes.find((cause) => CAUSE_LINE[cause].needsYou) ?? causes[0]!;
  return (
    <BoxRow data-attention={causes.join(' ')} className="grid grid-cols-[minmax(0,1fr)] items-start gap-x-3 gap-y-1 @lg:grid-cols-[minmax(0,1fr)_auto]">
      <span className="min-w-0">
        <span className="block">
          {entry.delivery ? <DeliveryLink delivery={entry.delivery} className={NAME_LINK} /> : <NamedLink href={hrefFor(entry.work_kind, entry.work_id)} name={entry.work_name} className={NAME_LINK} />}
        </span>
        <span className="block text-xs text-fg-muted">
          {KIND_WORD[entry.work_kind]}
          {entry.delivery?.pull_request === null ? ` · ${NOT_IN_PULL_REQUEST}` : null} · {CAUSE_LINE[shown].line}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted @lg:flex-col @lg:items-end">
        {causes.map((cause) => (
          <Badge key={cause} value={cause} />
        ))}
        <RelativeTime value={at} />
      </span>
    </BoxRow>
  );
}

/** The exceptions the planner must see, as the engine derives them; says so in words when there is none. */
export function NeedsAttention({ q }: { q: { data?: AttentionEntry[]; error: Error | null } }) {
  const repo = useChosenRepo();
  const items = attentionItems(q.data ?? []);
  return (
    <Box className="min-w-0" data-tour="needs-attention" role="region" aria-labelledby="needs-attention-heading">
      <BoxHeader className="flex items-center gap-2">
        <AlertIcon size={16} className="text-fg-muted" aria-hidden="true" />
        <h2 id="needs-attention-heading" className="text-sm font-semibold text-fg">
          Needs Attention
        </h2>
        {items.length > 0 && <CounterLabel>{items.length}</CounterLabel>}
      </BoxHeader>
      {q.error || q.data === undefined ? (
        <div className="p-4">
          <Loading q={q}>{() => null}</Loading>
        </div>
      ) : items.length === 0 ? (
        <Blankslate icon={CheckCircleIcon} heading={inRepo(NOTHING_NEEDS_ATTENTION, repo)} description="No failed task or review, stale review, unmet or missing outcome, missed close, unanswered edit or tick by somebody else, or decision that waits for you." />
      ) : (
        <div className="@container">
          {items.map((item) => (
            <AttentionRow key={`${item.entry.work_kind} ${item.entry.work_id}`} item={item} />
          ))}
        </div>
      )}
    </Box>
  );
}
