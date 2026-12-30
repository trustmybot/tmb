import type { ReactNode } from 'react';
import { type ChoiceFieldName, isRefusal, isStale, type IssueChoices, type PendingChange, type Row, valuesOf } from '../../api/index.ts';
import { ChangeOnGitHub } from '../../shared/index.ts';
import { type Choice, ChoiceMenu, Flash } from '../../ui/index.ts';
import { remoteUrl } from './remote.tsx';
import { None, Section } from './Section.tsx';
import { KeptEdit } from './WaitingChanges.tsx';

export interface ChoiceFieldProps {
  title: string;
  field: ChoiceFieldName;
  issue: Row;
  /** The fields changed on the issue's remote and not here, as the engine refuses them; their values are only shown. */
  changedOnRemote: readonly string[];
  /** The choices made in the sidebar, each saved in its turn. */
  made: IssueChoices;
  /** The issue's changes GitHub has not taken yet; the field shows GitHub's value and names its own beside it. */
  pending: readonly PendingChange[];
  /** The repo's own values; undefined until they are read. */
  choices: readonly Choice[] | undefined;
  /** Several values can be chosen; else one, or none. */
  multi?: boolean;
  /** The values as the sidebar shows them, for a field whose menu does not name them; called only when there are some. */
  children?: (values: string[]) => ReactNode;
}

/** A sidebar section whose menu saves each choice as it is made, and says beside itself why one was not saved. */
export function ChoiceField({ title, field, issue, changedOnRemote, made, pending, choices, multi = false, children }: ChoiceFieldProps) {
  const saved = valuesOf(issue, field);
  const { wanted, outcome } = made.of(field);
  const stale = outcome !== null && isStale(outcome.error);
  const refused = outcome?.error && isRefusal(outcome.error) ? outcome.error : null;
  const saving = wanted !== null;
  const shown = wanted ?? saved;
  const chosen = made.chosen(field);
  const nameOf = (value: string) => {
    const choice = choices?.find((offered) => offered.value === value);
    return choice?.inLine ?? choice?.name ?? value;
  };
  const named = (values: readonly string[]) => values.map(nameOf).join(', ') || 'None';

  // A value the project no longer offers can still be seen and taken off.
  const held = [...new Set([...saved, ...chosen])].filter((value) => !choices?.some((choice) => choice.value === value)).map((value) => ({ value, name: value }));
  const options = [...(choices ?? []), ...held];
  const value = shown.length === 0 ? <None /> : children ? children(shown) : <span className="break-words text-fg">{named(shown)}</span>;
  const onRemote = changedOnRemote.includes(field);
  const kept = pending.find((change) => change.field === field);
  if (onRemote || choices === undefined) {
    return (
      <Section title={title} afterTitle={onRemote && <ChangeOnGitHub name={title} href={remoteUrl(issue)} data-tour="changed-on-remote" />}>
        {value}
        {kept && <KeptEdit change={kept} />}
      </Section>
    );
  }
  return (
    <Section title={title} aside={saving && <span className="font-normal">Saving…</span>}>
      {children && <div className="mb-2">{value}</div>}
      <div role="status">
        {stale && (
          <div className="mb-2">
            <Flash variant="warning">This issue changed elsewhere, so your choice was not saved: {named(outcome.values)}. This page now shows the issue as it is.</Flash>
          </div>
        )}
        {outcome?.error === null && !saving && <span className="sr-only">{title} saved</span>}
      </div>
      {refused && (
        <div className="mb-2">
          <Flash variant="danger">
            <div className="max-h-40 overflow-y-auto wrap-anywhere whitespace-pre-line">
              Not saved: {named(outcome!.values)}. {refused.message}
            </div>
          </Flash>
        </div>
      )}
      {/* Under the messages: an open menu would cover them. */}
      <ChoiceMenu label={title} none="None" prompt={children && `Choose ${title.toLowerCase()}`} multi={multi} options={children ? options.map((choice) => ({ ...choice, look: children([choice.value]) })) : options} chosen={chosen} onChange={(values) => made.choose(field, values, multi)} />
      {kept && <KeptEdit change={kept} />}
    </Section>
  );
}
