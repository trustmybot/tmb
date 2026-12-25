import { PlusIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useRef } from 'react';
import type { IssueCount, ProjectLabels } from '../../api/index.ts';
import { FIELD, pageHref } from '../../shared/index.ts';
import { Box, BoxHeader, BoxRow, Button, Flash, Label } from '../../ui/index.ts';
import { AREA_GROUP, type Draft, type Entry, isRedescribed, isRenamed, labelNames, nameOf, NO_GROUP, openIssues, prefixOf, takesGraphAreas } from './draft.ts';

export interface RowActions {
  change: (id: string, change: { value?: string; description?: string }) => void;
  open: (id: string) => void;
  close: (id: string) => void;
  remove: (id: string) => void;
  restore: (entry: Entry) => void;
  add: (group: string) => void;
  /** Adds a label by its whole name, its group being what stands before the first slash. */
  addNamed: (name: string, description: string) => void;
}

/** The issues that have each name, and the Issues list's filter that shows them. */
interface IssueCounts {
  by: Record<string, IssueCount>;
  filter: 'label' | 'type';
}

/** In a wrapping row: takes the room that is left, and a line of its own once that is under 12rem. */
const ROOM_OR_WRAP = 'min-w-[min(12rem,100%)] flex-1';

const labelCounts = (data: ProjectLabels): IssueCounts => ({ by: data.issues, filter: 'label' });

interface RowsProps {
  group: string;
  draft: Draft;
  counts: IssueCounts;
  /** What an entry is called, such as theme label. */
  noun: string;
  /** The entries shown as fields. */
  open: readonly string[];
  refusal: { message: string; entry: string | null } | null;
  busy: boolean;
  actions: RowActions;
}

const entriesOf = (draft: Draft, group: string) => draft.entries.filter((entry) => entry.group === group);

/** The rows of one group of the draft, each as text with its buttons, or as fields while it is edited. */
export function EntryRows({ group, draft, counts, noun, open, refusal, busy, actions }: RowsProps) {
  return entriesOf(draft, group).map((entry) => (
    <BoxRow key={entry.id} data-label-row={entry.id} className="space-y-2">
      {open.includes(entry.id) ? (
        <EntryFields entry={entry} noun={noun} busy={busy} actions={actions} />
      ) : (
        <EntryRow entry={entry} counts={counts} busy={busy} actions={actions} />
      )}
      {refusal?.entry === entry.id && <EntryRefusal message={refusal.message} />}
    </BoxRow>
  ));
}

export function LabelGroup({ data, ...rows }: Omit<RowsProps, 'counts' | 'noun'> & { data: ProjectLabels }) {
  const { group, draft, busy, actions } = rows;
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
      <EntryRows {...rows} counts={labelCounts(data)} noun={`${group} label`} />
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
            count={<IssueLinks name={area.name} counts={labelCounts(data)} />}
            note={area.repos.length > 0 ? `In ${area.repos.join(', ')}` : undefined}
          />
        </BoxRow>
      ))}
      {entriesOf(draft, group).length === 0 && areas.length === 0 && (
        <BoxRow>
          <p className="text-sm text-fg-muted">No labels in this group.</p>
        </BoxRow>
      )}
    </Box>
  );
}

/** Names with their descriptions and counts, and no button. */
export function ReadOnlyRows({ entries, counts }: { entries: Record<string, string>; counts: IssueCounts }) {
  return Object.entries(entries).map(([name, description]) => (
    <BoxRow key={name} data-label-row={name}>
      <LabelText name={name} description={description} count={<IssueLinks name={name} counts={counts} />} />
    </BoxRow>
  ));
}

const UNGROUPED_NOTE = "The project's own labels. An issue carries any number of these";

function UngroupedBox({ note, children }: { note: string; children: ReactNode }) {
  return (
    <Box data-label-ungrouped="">
      <BoxHeader>
        <h3 className="text-base font-semibold text-fg">Labels with no group</h3>
        <p className="text-xs text-fg-muted">{note}</p>
      </BoxHeader>
      {children}
    </Box>
  );
}

/** The project's own labels that are in no group, in a list the page does not edit. */
function UngroupedLabels({ labels, data }: { labels: Record<string, string>; data: ProjectLabels }) {
  if (Object.keys(labels).length === 0) return null;
  return (
    <UngroupedBox note={`${UNGROUPED_NOTE}; they are not edited here.`}>
      <ReadOnlyRows entries={labels} counts={labelCounts(data)} />
    </UngroupedBox>
  );
}

/** The draft's labels that are in no group, edited as a group's are. */
export function UngroupedEntries({ data, ...rows }: Omit<RowsProps, 'group' | 'counts' | 'noun'> & { data: ProjectLabels }) {
  if (entriesOf(rows.draft, NO_GROUP).length === 0) return null;
  return (
    <UngroupedBox note={`${UNGROUPED_NOTE}.`}>
      <EntryRows {...rows} group={NO_GROUP} counts={labelCounts(data)} noun="label" />
    </UngroupedBox>
  );
}

export const IN_USE_SOURCE = 'These come from the issues in the record, most of them mirrored from GitHub.';

export const InUseHeader = ({ text }: { text: string }) => (
  <div>
    <h3 className="text-base font-semibold text-fg">In use</h3>
    <p className="text-xs text-fg-muted">{text}</p>
  </div>
);

/** While the project has no list of its own, the labels its issues carry that tmb's default list lacks. */
export function LabelsInUse({ data }: { data: ProjectLabels }) {
  if (!data.default || data.problem !== null) return null;
  const shown = new Set([...labelNames(data.list), ...data.graph_areas.map((area) => area.name)]);
  const names = Object.keys(data.issues).filter((name) => !shown.has(name));
  if (names.length === 0) return null;
  return (
    <Box data-labels-in-use="">
      <BoxHeader>
        <InUseHeader text={`${IN_USE_SOURCE} They are not in tmb's default list, so they are not edited here.`} />
      </BoxHeader>
      <ReadOnlyRows entries={Object.fromEntries(names.map((name) => [name, name]))} counts={labelCounts(data)} />
    </Box>
  );
}

/** A list the page does not edit: each group, then the labels with no group, none of them edited here. */
export function FollowedList({ data }: { data: ProjectLabels }) {
  const { groups, other = {} } = data.list;
  return (
    <>
      {Object.entries(groups).map(([group, { labels }]) => (
        <Box key={group} data-label-group={group}>
          <BoxHeader>
            <h3 className="text-base font-semibold text-fg">{group}</h3>
          </BoxHeader>
          <ReadOnlyRows entries={labels} counts={labelCounts(data)} />
        </Box>
      ))}
      <UngroupedLabels labels={other} data={data} />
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

/** A name's open and closed issues, each count a link to the Issues list that shows them. */
function IssueLinks({ name, counts: { by, filter } }: { name: string; counts: IssueCounts }) {
  const { open, closed } = by[name] ?? { open: 0, closed: 0 };
  const link = (text: string, params: Record<string, string>) => (
    <a href={pageHref('issues', { [filter]: name, ...params })} aria-label={`${text}: ${name}`} className="tmb-link">
      {text}
    </a>
  );
  return (
    <>
      {open === 0 ? openIssues(0) : link(openIssues(open), {})}
      {closed > 0 && <> · {link(`${closed} closed`, { state: 'closed' })}</>}
    </>
  );
}

function LabelText({ name, chips, description, count, note, struck = false }: { name: string; chips?: ReactNode; description: string; count: ReactNode; note?: string; struck?: boolean }) {
  return (
    <div className={`${ROOM_OR_WRAP} space-y-1`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`text-sm font-semibold wrap-anywhere text-fg ${struck ? 'line-through' : ''}`}>{name}</span>
        {chips}
      </p>
      {description !== name && <p className="max-w-prose text-sm wrap-anywhere whitespace-pre-line text-fg-muted">{description}</p>}
      <p className="text-xs text-fg-muted tabular-nums">
        {count}
        {note !== undefined && ` · ${note}`}
      </p>
    </div>
  );
}

function EntryRow({ entry, counts, busy, actions }: { entry: Entry; counts: IssueCounts; busy: boolean; actions: RowActions }) {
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
    <div className="flex flex-wrap items-start gap-2">
      <LabelText name={name} chips={chips} description={entry.description} count={<IssueLinks name={entry.was?.name ?? nameOf(entry)} counts={counts} />} note={isRenamed(entry) ? `Was ${entry.was!.name}` : undefined} struck={entry.removed} />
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

function EntryFields({ entry, noun, busy, actions }: { entry: Entry; noun: string; busy: boolean; actions: RowActions }) {
  const which = entry.was?.name ?? `the new ${noun}`;
  const prefix = prefixOf(entry.group);
  return (
    <form
      aria-label={`Edit ${which}`}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        actions.close(entry.id);
      }}
    >
      <div className="@container">
        <div className="grid gap-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <label className="block space-y-1">
            <span className="block text-sm font-semibold text-fg">Name</span>
            <span className="flex flex-wrap items-center gap-1">
              {prefix !== '' && <span className="shrink-0 text-sm text-fg-muted">{prefix}</span>}
              <input className={`${FIELD} ${ROOM_OR_WRAP}`} aria-label={`Name of ${which}${prefix === '' ? '' : `, after ${prefix}`}`} autoFocus disabled={busy} value={entry.value} onChange={(e) => actions.change(entry.id, { value: e.target.value })} />
            </span>
          </label>
          <label className="block space-y-1">
            <span className="block text-sm font-semibold text-fg">Description</span>
            <input className={FIELD} aria-label={`Description of ${which}`} disabled={busy} value={entry.description} onChange={(e) => actions.change(entry.id, { description: e.target.value })} />
          </label>
        </div>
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
