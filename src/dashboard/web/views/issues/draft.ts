import type { IssueForm, IssueFormField, IssueOptions, Row } from '../../api/index.ts';

/** A form's answers by field id: text, or the options or boxes picked. */
export type Answers = Record<string, string | string[]>;

/** What the New issue form holds; `form` is null for a title and body of its own. */
export interface Draft {
  repo: string | null;
  form: IssueForm | null;
  title: string;
  body: string;
  answers: Answers;
  type: string;
  priority: string;
  labels: string[];
  milestone: string;
}

const AREA_GROUP = 'area';

const isEmpty = (answer: string | string[] | undefined) => answer === undefined || (typeof answer === 'string' ? answer.trim() === '' : answer.length === 0);

/** Whether the engine counts a field as a required one left empty: a required box unticked counts too. */
function leftEmpty(field: IssueFormField, answer: string | string[] | undefined): boolean {
  const ticked = Array.isArray(answer) ? answer : [];
  if (field.options.some((o) => typeof o !== 'string' && o.required && !ticked.includes(o.label))) return true;
  return field.required && isEmpty(answer);
}

export const emptyRequired = (form: IssueForm | null, answers: Answers): string[] =>
  (form?.fields ?? []).filter((field) => leftEmpty(field, answers[field.id])).map((field) => field.label);

const listed = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/**
 * What saving does about triage, in words, or null when nothing is missing: the engine marks an issue
 * with no type, priority or area label, or with a required form field left empty, while the group
 * that holds the mark has room for it.
 */
export function triageNotice(draft: Draft, options: IssueOptions): string | null {
  const inGroup = (group: string) => {
    const known = options.label_groups.find((g) => g.name === group);
    const names = new Set([...draft.labels, ...(draft.form?.labels ?? [])]);
    return known?.labels.filter((label) => names.has(label.name)).length ?? 0;
  };
  const empty = emptyRequired(draft.form, draft.answers);
  const lacks = [
    ...(draft.type || draft.form?.type ? [] : ['no type']),
    ...(draft.priority ? [] : ['no priority']),
    ...(inGroup(AREA_GROUP) > 0 ? [] : ['no area label']),
  ];
  if (empty.length === 0 && lacks.length === 0) return null;
  const why = [
    ...(lacks.length > 0 ? [`It has ${listed(lacks)}.`] : []),
    ...(empty.length > 0 ? [`${empty.length === 1 ? 'A required field is' : 'Required fields are'} empty: ${listed(empty)}.`] : []),
  ].join(' ');
  const limit = options.label_groups.find((g) => g.name === options.triage_group)?.at_most ?? null;
  if (options.triage_group === null || (limit !== null && inGroup(options.triage_group) >= limit)) {
    return `You can still save this issue. ${why} It will not be marked for triage, as the project's labels leave no place for the mark.`;
  }
  const onlyArea = empty.length === 0 && lacks.length === 1 && lacks[0] === 'no area label';
  return `You can still save this issue; it will be marked for triage${onlyArea ? ' unless its text names a file whose area tmb knows' : ''}. ${why}`;
}

/** Why the form cannot be saved yet, or null. */
export function saveBlocker(draft: Draft, severalRepos: boolean): string | null {
  if (severalRepos && draft.repo === null) return 'Choose the repo to save this issue in.';
  return draft.title.trim() === '' ? 'Give the issue a title to save it.' : null;
}

/** What issue_create is sent: only what was filled in, and the form's answers in place of a body. */
export function createRequest(draft: Draft): Row {
  const ids = new Set(draft.form?.fields.map((field) => field.id));
  return {
    title: draft.title.trim(),
    ...(draft.repo === null ? {} : { repo: draft.repo }),
    ...(draft.form === null
      ? { body: draft.body }
      : { form: draft.form.file, fields: Object.fromEntries(Object.entries(draft.answers).filter(([id, answer]) => ids.has(id) && !isEmpty(answer))) }),
    ...(draft.type ? { type: draft.type } : {}),
    ...(draft.priority ? { priority: draft.priority } : {}),
    ...(draft.labels.length > 0 ? { labels: draft.labels } : {}),
    ...(draft.milestone ? { milestone: draft.milestone } : {}),
  };
}
