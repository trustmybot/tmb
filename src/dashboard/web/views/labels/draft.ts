// The Human's unsaved edit of the label list: what changed, the whole list a save sends, and which
// labels that open issues carry the save would take out of the list.
import { AREA_GROUP, type LabelList, type ProjectLabels } from '../../api/index.ts';

export { AREA_GROUP };

/** The group of names that are in none, such as the issue types and a label list's `other`: such a name has no group in front. */
export const NO_GROUP = '';

const GROUP_END = '/';

/** What stands in front of the names of a group. */
export const prefixOf = (group: string) => (group === NO_GROUP ? '' : `${group}${GROUP_END}`);

/** One label or type in the draft. Its name is its group's prefix and `value`. */
export interface Entry {
  id: string;
  group: string;
  value: string;
  description: string;
  /** The label as it was read; null for one the draft adds. */
  was: { name: string; description: string } | null;
  removed: boolean;
}

/** `read` is the list the draft started from. */
export interface Draft {
  read: LabelList;
  entries: Entry[];
}

/** A label open issues carry that a save takes out of the list, with its new name when it is renamed. */
export interface CarriedChange {
  name: string;
  to: string | null;
  issues: number;
}

export const nameOf = (entry: Entry) => `${prefixOf(entry.group)}${entry.value.trim()}`;

export const isRenamed = (entry: Entry) => entry.was !== null && !entry.removed && nameOf(entry) !== entry.was.name;

export const isRedescribed = (entry: Entry) => entry.was !== null && !entry.removed && entry.description.trim() !== entry.was.description;

export const isEdited = (entry: Entry) => entry.was === null || entry.removed || isRenamed(entry) || isRedescribed(entry);

export const isChanged = (draft: Draft) => draft.entries.some(isEdited);

/** A draft of the list as read, or, where the project has none, of the names `start` holds, none of them an edit yet. */
export function startDraft(read: LabelList, start: LabelList = read): Draft {
  const entries = [...Object.entries(start.groups), [NO_GROUP, { labels: start.other ?? {} }] as const].flatMap(([group, { labels }]) =>
    Object.entries(labels).map(([name, description]) => ({ id: name, group, value: name.slice(prefixOf(group).length), description, was: { name, description }, removed: false })),
  );
  return { read, entries };
}

export const withEntry = (draft: Draft, id: string, change: Partial<Pick<Entry, 'value' | 'description' | 'removed'>>): Draft => ({
  ...draft,
  entries: draft.entries.map((entry) => (entry.id === id ? { ...entry, ...change } : entry)),
});

export const withNewEntry = (draft: Draft, id: string, group: string): Draft => ({
  ...draft,
  entries: [...draft.entries, { id, group, value: '', description: '', was: null, removed: false }],
});

/** Why the label cannot join the draft as typed, or null when it can. */
export function newLabelProblem(name: string, description: string): string | null {
  const parts = name.split(GROUP_END);
  if (name.trim() === '') return 'Give the label a name.';
  if (parts.some((part) => part.trim() === '')) return 'Write a name on both sides of the slash, such as theme/speed, or leave the slash out for a label with no group.';
  if (description.trim() === '') return 'Give the label a description: every label says what it means.';
  return null;
}

/** The draft with a label of that whole name: in the group before its first slash, which the draft gains when it is new, or in no group without one. */
export function withNewLabel(draft: Draft, id: string, name: string, description: string): Draft {
  const slash = name.indexOf(GROUP_END);
  const group = slash === -1 ? NO_GROUP : name.slice(0, slash).trim();
  return withEntry(withNewEntry(draft, id, group), id, { value: name.slice(slash + 1), description });
}

/** The draft without a label it added, or with a label of the list marked removed. */
export function withoutEntry(draft: Draft, id: string): Draft {
  const added = draft.entries.some((entry) => entry.id === id && entry.was === null);
  return added ? { ...draft, entries: draft.entries.filter((entry) => entry.id !== id) } : withEntry(draft, id, { removed: true });
}

/** The entry back as it was read. */
export const restored = (draft: Draft, entry: Entry): Draft =>
  entry.was === null ? draft : withEntry(draft, entry.id, { value: entry.was.name.slice(prefixOf(entry.group).length), description: entry.was.description, removed: false });

const kept = (draft: Draft) => draft.entries.filter((entry) => !entry.removed);

/** The groups to show, in the list's order, with the area group last when the list names none. */
export const groupNames = (list: LabelList) => [...new Set([...Object.keys(list.groups), AREA_GROUP])];

/** A list whose names in no group are a group of their own, as the issue types are held, and not its `other`. */
const holdsNoGroupAsGroup = (list: LabelList) => NO_GROUP in list.groups;

const withGroupsOf = (draft: Draft, entries: Entry[]) => [...new Set([...groupNames(draft.read), ...entries.map((entry) => entry.group)])];

/** The groups of a label list's draft to show: the list's, then each one the draft adds. */
export const draftGroups = (draft: Draft) => withGroupsOf(draft, draft.entries).filter((group) => group !== NO_GROUP);

/** Every name in the list, those in no group last. */
export const labelNames = (list: LabelList) => [...Object.values(list.groups).flatMap(({ labels }) => Object.keys(labels)), ...Object.keys(list.other ?? {})];

export const takesGraphAreas = (draft: Draft) => !kept(draft).some((entry) => entry.group === AREA_GROUP);

/** The first added or renamed label that has another one's name, which a list cannot hold twice; null when every name differs. */
export function duplicateOf(draft: Draft): Entry | null {
  const names = kept(draft).map(nameOf);
  const taken = (name: string) => names.indexOf(name) !== names.lastIndexOf(name);
  return kept(draft).find((entry) => (entry.was === null || isRenamed(entry)) && taken(nameOf(entry))) ?? null;
}

/** The whole list a save sends: each group's limit is kept, and a mapping to a renamed label follows it. */
export function listOf(draft: Draft): LabelList {
  const { groups, other, mapping, ...rest } = draft.read;
  const labelsOf = (group: string) => Object.fromEntries(kept(draft).filter((entry) => entry.group === group).map((entry) => [nameOf(entry), entry.description.trim()]));
  const names = withGroupsOf(draft, kept(draft)).filter((group) => group in groups || (group !== NO_GROUP && kept(draft).some((entry) => entry.group === group)));
  const list: LabelList = { ...rest, groups: Object.fromEntries(names.map((group) => [group, { ...groups[group], labels: labelsOf(group) }])) };
  const ungrouped = labelsOf(NO_GROUP);
  if (!holdsNoGroupAsGroup(draft.read) && (other !== undefined || Object.keys(ungrouped).length > 0)) list.other = ungrouped;
  if (mapping === undefined) return list;
  const renames = new Map(draft.entries.filter(isRenamed).map((entry) => [entry.was!.name, nameOf(entry)]));
  return { ...list, mapping: Object.fromEntries(Object.entries(mapping).map(([own, target]) => [own, renames.get(target) ?? target])) };
}

/** Each label open issues carry that the draft renames or takes out of the list, the code graph's areas included. */
export function carriedChanges(draft: Draft, data: Pick<ProjectLabels, 'graph_areas' | 'open_issues'>): CarriedChange[] {
  const areas = data.graph_areas.map((area) => area.name);
  const after = new Set([...kept(draft).map(nameOf), ...(takesGraphAreas(draft) ? areas : [])]);
  const renamed = draft.entries.filter(isRenamed).map((entry) => ({ name: entry.was!.name, to: nameOf(entry) }));
  const areasBefore = takesGraphAreas(startDraft(draft.read)) ? areas : [];
  const dropped = [...draft.entries.filter((entry) => entry.removed).map((entry) => entry.was!.name), ...areasBefore].filter((name) => !after.has(name)).map((name) => ({ name, to: null }));
  return [...renamed, ...dropped].map((change) => ({ ...change, issues: data.open_issues[change.name] ?? 0 })).filter((change) => change.issues > 0);
}

export const openIssues = (count: number) => `${count} open ${count === 1 ? 'issue' : 'issues'}`;

export const changeText = ({ name, to, issues }: CarriedChange) =>
  `${openIssues(issues)} ${issues === 1 ? 'carries' : 'carry'} ${name}, which this change ${to === null ? 'takes out of the list' : `renames to ${to}`}.`;

const NAMELESS = ['a name in types ', 'a label with no group '];

/** The entry a refusal names, by its name in the draft or, for a removed one, the name it had; null when it names none. */
export function refusedEntry(draft: Draft, message: string): Entry | null {
  const names = (name: string) => message.includes(`the label ${name} `) || message.includes(`the label ${JSON.stringify(name)} `) || message.includes(`names ${JSON.stringify(name)},`) || message.includes(`the type ${name} `) || (name === '' && NAMELESS.some((start) => message.startsWith(start)));
  return draft.entries.find((entry) => names(entry.removed ? entry.was!.name : nameOf(entry))) ?? null;
}
