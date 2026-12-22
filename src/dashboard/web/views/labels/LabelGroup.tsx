import { PlusIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useRef } from 'react';
import type { ProjectLabels } from '../../api/index.ts';
import { FIELD } from '../../shared/index.ts';
import { Box, BoxHeader, BoxRow, Button, Flash, Label } from '../../ui/index.ts';
import { AREA_GROUP, type Draft, type Entry, isRedescribed, isRenamed, nameOf, openIssues, takesGraphAreas } from './draft.ts';

export interface RowActions {
  change: (id: string, change: { value?: string; description?: string }) => void;
  open: (id: string) => void;
  close: (id: string) => void;
  remove: (id: string) => void;
  restore: (entry: Entry) => void;
  add: (group: string) => void;
}

interface Props {
  group: string;
  draft: Draft;
  data: ProjectLabels;
  /** The entries shown as fields. */
  open: readonly string[];
  refusal: { message: string; entry: string | null } | null;
  busy: boolean;
  actions: RowActions;
}

export function LabelGroup({ group, draft, data, open, refusal, busy, actions }: Props) {
  const entries = draft.entries.filter((entry) => entry.group === group);
  const areas = group === AREA_GROUP && takesGraphAreas(draft) ? data.graph_areas : [];
  const limit = draft.read.groups[group]?.at_most;
  return (
    <Box data-label-group={group}>
      <BoxHeader className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-fg">{group}</h3>
          <p className="text-xs text-fg-muted">{limit === undefined ? 'An issue carries any number of these.' : `An issue carries at most ${limit} of these.`}</p>
        </div>
        <Button size="small" leadingVisual={PlusIcon} disabled={busy} aria-label={`Add a label to ${group}`} onClick={() => actions.add(group)}>
          Add a label
        </Button>
      </BoxHeader>
      {entries.map((entry) => (
        <BoxRow key={entry.id} data-label-row={entry.id} className="space-y-2">
          {open.includes(entry.id) ? (
            <EntryFields entry={entry} busy={busy} actions={actions} />
          ) : (
            <EntryRow entry={entry} issues={data.open_issues[entry.was?.name ?? nameOf(entry)] ?? 0} busy={busy} actions={actions} />
          )}
          {refusal?.entry === entry.id && <EntryRefusal message={refusal.message} />}
        </BoxRow>
      ))}
      {areas.length > 0 && (
        <BoxRow>
          <p className="max-w-prose text-sm text-fg-muted">The labels below are the code graph's areas, so they are not edited here. An area label you add takes the place of all of them.</p>
        </BoxRow>
      )}
      {areas.map((area) => (
        <BoxRow key={area.name} data-graph-area={area.name}>
          <LabelText
            name={area.name}
            chips={<Label>From the code graph</Label>}
            description={area.description}
            count={openIssues(data.open_issues[area.name] ?? 0)}
            note={area.repos.length > 0 ? `In ${area.repos.join(', ')}` : undefined}
          />
        </BoxRow>
      ))}
      {entries.length === 0 && areas.length === 0 && (
        <BoxRow>
          <p className="text-sm text-fg-muted">No labels in this group.</p>
        </BoxRow>
      )}
    </Box>
  );
}

/** The project's own labels that are in no group: shown, and kept by a save as they are, but not edited here. */
export function UngroupedLabels({ labels, openIssuesBy }: { labels: Record<string, string>; openIssuesBy: ProjectLabels['open_issues'] }) {
  const entries = Object.entries(labels);
  if (entries.length === 0) return null;
  return (
    <Box data-label-ungrouped="">
      <BoxHeader>
        <h3 className="text-base font-semibold text-fg">Labels with no group</h3>
        <p className="text-xs text-fg-muted">The project's own labels. An issue carries any number of these; they are not edited here.</p>
      </BoxHeader>
      {entries.map(([name, description]) => (
        <BoxRow key={name} data-label-row={name}>
          <LabelText name={name} description={description} count={openIssues(openIssuesBy[name] ?? 0)} />
        </BoxRow>
      ))}
    </Box>
  );
}

/** A list that follows the issue remote: each group, then the labels with no group, none of them edited here. */
export function FollowedList({ data }: { data: ProjectLabels }) {
  const { groups, other = {} } = data.list;
  return (
    <>
      {Object.entries(groups).map(([group, { labels }]) => (
        <Box key={group} data-label-group={group}>
          <BoxHeader>
            <h3 className="text-base font-semibold text-fg">{group}</h3>
          </BoxHeader>
          {Object.entries(labels).map(([name, description]) => (
            <BoxRow key={name} data-label-row={name}>
              <LabelText name={name} description={description} count={openIssues(data.open_issues[name] ?? 0)} />
            </BoxRow>
          ))}
        </Box>
      ))}
      <UngroupedLabels labels={other} openIssuesBy={data.open_issues} />
    </>
  );
}

/** Why the save was refused, brought into view: Save is pressed from anywhere on the page. */
function EntryRefusal({ message }: { message: string }) {
  const at = useRef<HTMLDivElement>(null);
  useEffect(() => at.current?.scrollIntoView({ block: 'center' }), [message]);
  return (
    <div ref={at}>
      <Flash variant="danger">{message}</Flash>
    </div>
  );
}

function LabelText({ name, chips, description, count, note, struck = false }: { name: string; chips?: ReactNode; description: string; count: string; note?: string; struck?: boolean }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`text-sm font-semibold wrap-anywhere text-fg ${struck ? 'line-through' : ''}`}>{name}</span>
        {chips}
      </p>
      <p className="max-w-prose text-sm wrap-anywhere whitespace-pre-line text-fg-muted">{description}</p>
      <p className="text-xs text-fg-muted tabular-nums">{note === undefined ? count : `${count} · ${note}`}</p>
    </div>
  );
}

function EntryRow({ entry, issues, busy, actions }: { entry: Entry; issues: number; busy: boolean; actions: RowActions }) {
  const name = entry.removed ? entry.was!.name : nameOf(entry);
  const changed = entry.removed || isRenamed(entry) || isRedescribed(entry);
  const chips = (
    <>
      {entry.was === null && <Label>Added</Label>}
      {entry.removed && <Label>Removed</Label>}
      {isRenamed(entry) && <Label>Renamed</Label>}
      {isRedescribed(entry) && <Label>New description</Label>}
    </>
  );
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
      <LabelText name={name} chips={chips} description={entry.description} count={openIssues(issues)} note={isRenamed(entry) ? `Was ${entry.was!.name}` : undefined} struck={entry.removed} />
      <div className="flex shrink-0 flex-wrap gap-2">
        {changed && (
          <Button size="small" disabled={busy} aria-label={`Undo the change to ${entry.was!.name}`} onClick={() => actions.restore(entry)}>
            Undo
          </Button>
        )}
        {!entry.removed && (
          <>
            <Button size="small" disabled={busy} aria-label={`Edit ${name}`} onClick={() => actions.open(entry.id)}>
              Edit
            </Button>
            <Button size="small" disabled={busy} aria-label={`Remove ${name}`} onClick={() => actions.remove(entry.id)}>
              Remove
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function EntryFields({ entry, busy, actions }: { entry: Entry; busy: boolean; actions: RowActions }) {
  const which = entry.was?.name ?? `the new ${entry.group} label`;
  return (
    <form
      aria-label={`Edit ${which}`}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        actions.close(entry.id);
      }}
    >
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <label className="block space-y-1">
          <span className="block text-sm font-semibold text-fg">Name</span>
          <span className="flex items-center gap-1">
            <span className="shrink-0 text-sm text-fg-muted">{entry.group}/</span>
            <input className={FIELD} aria-label={`Name of ${which}, after ${entry.group}/`} autoFocus disabled={busy} value={entry.value} onChange={(e) => actions.change(entry.id, { value: e.target.value })} />
          </span>
        </label>
        <label className="block space-y-1">
          <span className="block text-sm font-semibold text-fg">Description</span>
          <input className={FIELD} aria-label={`Description of ${which}`} disabled={busy} value={entry.description} onChange={(e) => actions.change(entry.id, { description: e.target.value })} />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="small" disabled={busy}>
          Done
        </Button>
        <Button size="small" disabled={busy} onClick={() => (entry.was === null ? actions.remove(entry.id) : actions.restore(entry))}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
