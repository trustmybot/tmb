import type { ReactNode } from 'react';
import { isStale, keptIn, type PendingChange, type Row, type useIssueWrite } from '../../api/index.ts';
import { type Choice, ChoiceMenu, Flash } from '../../ui/index.ts';
import { ChangedOnGitHub } from './remote.tsx';
import { None, Section } from './Section.tsx';
import { KeptEdit } from './WaitingChanges.tsx';

type Field = 'assignees' | 'labels' | 'type' | 'priority' | 'milestone';

export interface ChoiceFieldProps {
  title: string;
  field: Field;
  issue: Row;
  /** The fields changed on the issue's remote and not here, as the engine refuses them; their values are only shown. */
  changedOnRemote: readonly string[];
  /** The one change under way in the sidebar: each starts from the issue as the one before it left it, never from an older read. */
  write: ReturnType<typeof useIssueWrite>;
  /** The issue's changes GitHub has not taken yet; the field shows GitHub's value and names its own beside it. */
  pending: readonly PendingChange[];
  /** The repo's own values; undefined until they are read. */
  choices: readonly Choice[] | undefined;
  /** Several values can be chosen; else one, or none. */
  multi?: boolean;
  /** The values as the sidebar shows them, for a field whose menu does not name them; called only when there are some. */
  children?: (values: string[]) => ReactNode;
}

function valuesOf(issue: Row, field: Field): string[] {
  const value = issue[field];
  if (Array.isArray(value)) return value.map(String);
  return value === null || value === undefined || value === '' ? [] : [String(value)];
}

const sameValues = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/** A sidebar section whose menu saves each choice as it is made, and says beside itself why one was not saved. */
export function ChoiceField({ title, field, issue, changedOnRemote, write, pending, choices, multi = false, children }: ChoiceFieldProps) {
  const saved = valuesOf(issue, field);
  const sent = write.variables !== undefined && field in write.variables ? valuesOf(write.variables, field) : null;
  const stale = isStale(write.error);
  const refused = sent !== null && !stale && keptIn(write.error).length === 0 ? write.error : null;
  const saving = sent !== null && write.isPending;
  const shown = saving ? sent : saved;
  // A refused list stays in the menu, so it can be put right one value at a time.
  const chosen = saving || (multi && refused) ? sent! : saved;
  const nameOf = (value: string) => choices?.find((choice) => choice.value === value)?.name ?? value;
  const named = (values: readonly string[]) => values.map(nameOf).join(', ') || 'None';

  const choose = (wanted: string[]) => {
    if (sameValues(wanted, saved)) return write.reset();
    write.mutate({ updated_at: issue['updated_at'], [field]: multi ? wanted : (wanted[0] ?? '') });
  };

  // A value the project no longer offers can still be seen and taken off.
  const held = [...new Set([...saved, ...chosen])].filter((value) => !choices?.some((choice) => choice.value === value)).map((value) => ({ value, name: value }));
  const options = [...(choices ?? []), ...held];
  const value = shown.length === 0 ? <None /> : children ? children(shown) : <span className="break-words text-fg">{named(shown)}</span>;
  const onRemote = changedOnRemote.includes(field);
  const kept = pending.find((change) => change.field === field);
  if (onRemote || choices === undefined) {
    return (
      <Section title={title}>
        {value}
        {kept && <KeptEdit change={kept} />}
        {onRemote && <ChangedOnGitHub row={issue} />}
      </Section>
    );
  }
  return (
    <Section title={title} aside={saving && <span className="font-normal">Saving…</span>}>
      {children && <div className="mb-2">{value}</div>}
      <div role="status">
        {sent !== null && stale && (
          <div className="mb-2">
            <Flash variant="warning">This issue changed elsewhere, so your choice was not saved: {named(sent)}. This page now shows the issue as it is.</Flash>
          </div>
        )}
        {sent !== null && write.isSuccess && <span className="sr-only">{title} saved</span>}
      </div>
      {refused && (
        <div className="mb-2">
          <Flash variant="danger">
            <div className="max-h-40 overflow-y-auto wrap-anywhere whitespace-pre-line">
              Not saved: {named(sent!)}. {refused.message}
            </div>
          </Flash>
        </div>
      )}
      {/* Under the messages: an open menu would cover them. */}
      <ChoiceMenu label={title} none="None" prompt={children && `Choose ${title.toLowerCase()}`} multi={multi} busy={write.isPending} options={children ? options.map((choice) => ({ ...choice, look: children([choice.value]) })) : options} chosen={chosen} onChange={choose} />
      {kept && <KeptEdit change={kept} />}
    </Section>
  );
}
