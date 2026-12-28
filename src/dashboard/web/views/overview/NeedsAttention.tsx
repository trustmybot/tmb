import { AlertIcon, CheckCircleIcon } from '@primer/octicons-react';
import type { AttentionEntry } from '../../api/index.ts';
import { Badge, DeliveryLink, hrefFor, inRepo, Loading, NamedLink, NOT_IN_PULL_REQUEST, useChosenRepo } from '../../shared/index.ts';
import { Blankslate, Box, BoxHeader, BoxRow, CounterLabel, RelativeTime } from '../../ui/index.ts';

export const NOTHING_NEEDS_ATTENTION = 'Nothing Needs Attention';

const KIND_WORD = { task: 'Task', feature: 'Delivery', issue: 'Issue' } as const;

const USER_ACTION: Partial<Record<AttentionEntry['cause'], string>> = {
  text_edited: 'open the issue to compare the texts and choose one',
  ticks_unconfirmed: 'open the issue to confirm the ticked outcomes, or untick them on GitHub',
};

const NAME_LINK = 'break-words font-semibold text-fg hover:text-accent hover:underline';

/** The columns every row shares, the status's as wide as the longest one; in a narrow card each row is stacked. */
const ATTENTION_COLUMNS = 'grid grid-cols-[minmax(0,1fr)] gap-x-3 @lg:grid-cols-[auto_minmax(0,1fr)_auto]';

function AttentionRow({ entry }: { entry: AttentionEntry }) {
  return (
    <BoxRow data-attention={entry.cause} className="col-span-full grid grid-cols-subgrid items-start gap-y-1">
      <span className="mt-0.5">
        <Badge value={entry.cause} />
      </span>
      <span className="min-w-0">
        <span className="block">
          {entry.delivery ? <DeliveryLink delivery={entry.delivery} className={NAME_LINK} /> : <NamedLink href={hrefFor(entry.work_kind, entry.work_id)} name={entry.work_name} className={NAME_LINK} />}
        </span>
        <span className="block text-xs text-fg-muted">
          {KIND_WORD[entry.work_kind]}
          {entry.delivery?.pull_request === null ? ` · ${NOT_IN_PULL_REQUEST}` : null} · {USER_ACTION[entry.cause] ?? `resolve with ${entry.resolved_by}`}
        </span>
      </span>
      <span className="text-xs text-fg-muted @lg:mt-0.5">
        <RelativeTime value={entry.at} />
      </span>
    </BoxRow>
  );
}

/** The exceptions the planner must see, as the engine derives them; says so in words when there is none. */
export function NeedsAttention({ q }: { q: { data?: AttentionEntry[]; error: Error | null } }) {
  const repo = useChosenRepo();
  return (
    <Box className="min-w-0" data-tour="needs-attention" role="region" aria-labelledby="needs-attention-heading">
      <BoxHeader className="flex items-center gap-2">
        <AlertIcon size={16} className="text-fg-muted" aria-hidden="true" />
        <h2 id="needs-attention-heading" className="text-sm font-semibold text-fg">
          Needs Attention
        </h2>
        {q.data && q.data.length > 0 && <CounterLabel>{q.data.length}</CounterLabel>}
      </BoxHeader>
      {q.error || q.data === undefined ? (
        <div className="p-4">
          <Loading q={q}>{() => null}</Loading>
        </div>
      ) : q.data.length === 0 ? (
        <Blankslate icon={CheckCircleIcon} heading={inRepo(NOTHING_NEEDS_ATTENTION, repo)} description="No failed task or review, stale review, unmet or missing outcome, missed close, unanswered edit or tick by somebody else, or decision that waits for the user." />
      ) : (
        <div className="@container">
          <div data-attention-rows="" className={ATTENTION_COLUMNS}>
            {q.data.map((entry) => (
              <AttentionRow key={`${entry.work_id} ${entry.cause} ${entry.revision}`} entry={entry} />
            ))}
          </div>
        </div>
      )}
    </Box>
  );
}
