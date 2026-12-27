// The required outcomes somebody else ticked on GitHub, which count for the issue's close once the user confirms them.
import { ChecklistIcon } from '@primer/octicons-react';
import { type ShownTicks, useTicksConfirm } from '../../api/index.ts';
import { Button, Flash, RelativeTime } from '../../ui/index.ts';

const LIST = new Intl.ListFormat('en-GB');

const tickerOf = ({ tickedBy }: ShownTicks['outcomes'][number]) => (tickedBy === null ? 'Somebody' : (tickedBy.login ?? 'An account GitHub no longer names'));

function Ticks({ ticks: { outcomes }, busy, onConfirm }: { ticks: ShownTicks; busy: boolean; onConfirm: () => void }) {
  const byTicker = [...new Set(outcomes.map(tickerOf))].map((ticker) => ({ ticker, ticked: outcomes.filter((outcome) => tickerOf(outcome) === ticker) }));
  return (
    <div data-ticks className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <div className="flex min-w-0 items-start gap-1.5">
        <ChecklistIcon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
        <div className="min-w-0 wrap-anywhere">
          {byTicker.map(({ ticker, ticked }) => (
            <p key={ticker}>
              <span className="font-semibold">{ticker}</span> ticked {LIST.format(ticked.map(({ outcome }) => `“${outcome}”`))} on GitHub
              {ticked[0]!.tickedBy && (
                <>
                  {' '}
                  <RelativeTime value={ticked[0]!.tickedBy.at} />
                </>
              )}
            </p>
          ))}
        </div>
      </div>
      <Button size="small" aria-label={`Confirm: ticked by ${LIST.format(byTicker.map(({ ticker }) => ticker))}`} disabled={busy} onClick={onConfirm}>
        Confirm
      </Button>
      <span className="text-xs text-fg-muted">Confirming may close the issue.</span>
    </div>
  );
}

export function TicksToConfirm({ id, ticks }: { id: string; ticks: readonly ShownTicks[] }) {
  const confirm = useTicksConfirm(id);
  const refused = (confirm.data ?? []).filter(({ result }) => result === 'refused');
  return (
    <>
      {ticks.map((each) => (
        <Ticks key={each.id} ticks={each} busy={confirm.isPending} onConfirm={() => confirm.mutate([each.id])} />
      ))}
      {refused.map((each) => (
        <Flash key={each.id} variant="danger">{`Nothing was confirmed: ${each.why ?? 'the ticks changed'}.`}</Flash>
      ))}
      {confirm.error && <Flash variant="danger">{confirm.error.message}</Flash>}
    </>
  );
}
