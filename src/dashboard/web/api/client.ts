import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { keepPreviousData, notifyManager, type QueryClient, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ActiveBuild, AnsweredRemoteEdit, AnsweredRemoteEdits, AnsweredTicks, ConfirmedTicks, FieldConflict, GraphBuild, GraphBuildList, GraphStatus, GraphUpdate, GraphUpdateList, IssueDetail, IssueLinkKind, LabelList, LinkedIssue, Milestone, NoticeLimits, PendingChange, PendingValue, PinList, ProjectTypes, RecordVersion, RefusedEdit, Row, SyncPush, WriteToken } from '../../answers/index.ts';
import type { ThemeSettingName, ThemeValues } from '../../../theme-settings.ts';
import { type Choice, type ChoiceFieldName, type FieldChoice, fieldsSetBy, isListField, type IssueFieldName, issueWrites, type ListChoice, sameValues, valuesOf, valuesToSend } from './issueWrites.ts';
import { readQueue } from './readQueue.ts';

export interface RemoteEditAnswer {
  id: string;
  token: string;
  keep: 'mine' | 'remote';
}

export const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

const POLL_MS = 2000;

/** A failed read keeps the server's answer: its `error` code and its message in words, as a change's failure does. */
async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`/api/${path}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as Row;
    throw new ApiError(res.status, typeof body['message'] === 'string' ? body : { ...body, message: `${path}: HTTP ${res.status}` });
  }
  return (await res.json()) as T;
}

/** How many times a read that failed is tried again; a refusal (4xx) is the server's answer, never tried again. */
const READ_RETRIES = 3;

export const retryRead = (failures: number, error: Error) => !(error instanceof ApiError && error.status < 500) && failures < READ_RETRIES;

const readOptions = <T>(path: string) => ({ queryKey: [path], queryFn: () => getJson<T>(path), retry: retryRead });

export function useApi<T>(path: string, opts: { keepPrevious?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    ...readOptions<T>(path),
    enabled: opts.enabled ?? true,
    ...(opts.keepPrevious ? { placeholderData: keepPreviousData } : {}),
  });
}

/** How many of the reads that one press can start by the dozen run at once. */
const QUEUED_READS = 3;
const queuedRead = readQueue(QUEUED_READS);

/** A read that waits its turn among the others of its kind, and is never sent when what asked for it is gone by then. */
export function useQueuedApi<T>(path: string) {
  return useQuery({ queryKey: [path], queryFn: ({ signal }) => queuedRead(signal, () => getJson<T>(path)), retry: retryRead });
}

/** Several reads at once, as many as `paths`, each as `useApi` reads it. */
export const useApis = <T>(paths: readonly string[]) => useQueries({ queries: paths.map((path) => readOptions<T>(path)) });

/** A list the server cuts into pages, each read from the row after those shown until every matching row is; the last answer stays while another list's first page loads. */
export function useApiPages<T extends { rows: unknown[]; matching: number }>(path: string, opts: { enabled: boolean }) {
  return useInfiniteQuery({
    queryKey: [path, 'pages'],
    queryFn: ({ pageParam }) => getJson<T>(`${path}${path.includes('?') ? '&' : '?'}offset=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last: T, pages: T[]) => {
      const shown = pages.reduce((sum, page) => sum + page.rows.length, 0);
      return last.rows.length > 0 && shown < last.matching ? shown : undefined;
    },
    retry: retryRead,
    enabled: opts.enabled,
    placeholderData: keepPreviousData,
  });
}

/** The graph's status poll, which says when the graph reads are to be fetched again. */
const GRAPH_STATUS = 'graph/status';

/** A read of the code graph: it follows the graph's commit, never the record's version. */
const isGraphRead = (key: readonly unknown[]) => typeof key[0] === 'string' && key[0].startsWith('graph/');

/** The workspace's repos the Code page lists: kept in the record's settings, so a change to the record refetches them. */
const GRAPH_REPOS = 'graph/repos';

/** The queries a data_version change refetches: everything but the poll itself, the token and the graph reads, except the repo list. */
export const liveRefreshes = (key: readonly unknown[]) => key[0] !== '__version' && key[0] !== 'token' && (!isGraphRead(key) || key[0] === GRAPH_REPOS);

/** The queries a move of the graph refetches: every graph read but the status poll itself. */
export const graphRefreshes = (key: readonly unknown[]) => isGraphRead(key) && !String(key[0]).startsWith(GRAPH_STATUS);

/**
 * Whether the graph moved between two status answers: it reached another commit, or the base
 * branch moved, so the next read brings it forward, or a rebuild that was due is done, as after a
 * change of resolution strategy, checker or packages at the same commit.
 */
export const graphMoved = (seen: GraphStatus | null, now: GraphStatus) =>
  seen !== null && (seen.commit !== now.commit || seen.target !== now.target || (seen.due && !now.due));

/** Refetches what a change to the record changes. */
export const refetchRecordReads = (client: QueryClient) => client.invalidateQueries({ predicate: (q) => liveRefreshes(q.queryKey) });

/** Refetches the graph reads. */
export const refetchGraphReads = (client: QueryClient) => client.invalidateQueries({ predicate: (q) => graphRefreshes(q.queryKey) });

/** Follows the record; the poll's last answer, which also names the build that serves the page. */
export function useLiveRefresh(): RecordVersion | undefined {
  const client = useQueryClient();
  const seen = useRef<number | null>(null);
  const { data } = useQuery({
    queryKey: ['__version'],
    queryFn: () => getJson<RecordVersion>('version'),
    refetchInterval: POLL_MS,
  });
  useEffect(() => {
    if (!data) return;
    if (seen.current !== null && seen.current !== data.data_version) void refetchRecordReads(client);
    seen.current = data.data_version;
  }, [data, client]);
  return data;
}

/**
 * Polls the graph's status, with `query` naming the repo, and refetches the graph reads when the
 * graph moves; the answer, so the page can say a build is running.
 */
export function useGraphStatus(query: string): GraphStatus | undefined {
  const client = useQueryClient();
  const seen = useRef<GraphStatus | null>(null);
  const path = `${GRAPH_STATUS}?${query}`;
  const { data } = useQuery({ queryKey: [path], queryFn: () => getJson<GraphStatus>(path), refetchInterval: POLL_MS });
  useEffect(() => {
    if (!data) return;
    if (graphMoved(seen.current, data)) void refetchGraphReads(client);
    seen.current = data;
  }, [data, client]);
  return data;
}

const GRAPH_BUILDS = 'graph/builds';

export const buildActive = (build: GraphBuild | undefined): build is ActiveBuild => build?.state === 'queued' || build?.state === 'running';

const endOf = (build: GraphBuild | undefined) => (build?.state === 'succeeded' || build?.state === 'failed' ? build.endedAt : null);

/** The repos with a build that ended between `seen` and `now`, one that began and ended between them included. */
export const endedBuilds = (seen: readonly GraphBuild[] | null, now: readonly GraphBuild[]) =>
  seen === null
    ? []
    : now
        .filter((b) => {
          const before = seen.find((s) => s.repo === b.repo);
          return !buildActive(b) && (buildActive(before) || (endOf(b) !== null && endOf(b) !== endOf(before)));
        })
        .map((b) => b.repo);

/**
 * Polls the builds and refetches the graph reads, the cards among them, when
 * one ends, so the page shows the graph or the failure without a reload; each repo's build by name.
 */
export function useGraphBuilds(): GraphBuild[] | undefined {
  const client = useQueryClient();
  const seen = useRef<GraphBuild[] | null>(null);
  const { data } = useQuery({ queryKey: [GRAPH_BUILDS], queryFn: () => getJson<GraphBuildList>(GRAPH_BUILDS), refetchInterval: POLL_MS });
  useEffect(() => {
    if (!data) return;
    if (endedBuilds(seen.current, data.builds).length > 0) void client.invalidateQueries({ predicate: (q) => isGraphRead(q.queryKey) });
    seen.current = data.builds;
  }, [data, client]);
  return data?.builds;
}

/** Starts a code graph build: of one repo, none named in a project of one repo, or of every repo; `rebuild` reparses every file. */
export function useGraphBuild() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { repo?: string; all?: boolean; rebuild?: boolean }) => postJson('graph/build', body),
    onSettled: () => client.invalidateQueries({ predicate: (q) => isGraphRead(q.queryKey) }),
  });
}

const GRAPH_UPDATES = 'graph/updates';

/** When the update of `repo` last ended; null while it runs or when none was. */
const updateEnd = (updates: readonly GraphUpdate[], repo: string | null) => {
  const update = updates.find((u) => u.repo === repo);
  return update?.state === 'ended' ? update.endedAt : null;
};

/** Polls the updates and refetches the graph reads when one ends; each repo's update by name. */
export function useGraphUpdates(): GraphUpdate[] | undefined {
  const client = useQueryClient();
  const seen = useRef<GraphUpdate[] | null>(null);
  const { data } = useQuery({ queryKey: [GRAPH_UPDATES], queryFn: () => getJson<GraphUpdateList>(GRAPH_UPDATES), refetchInterval: POLL_MS });
  useEffect(() => {
    if (!data) return;
    const before = seen.current;
    seen.current = data.updates;
    if (before !== null && data.updates.some((u) => u.state === 'ended' && u.endedAt !== updateEnd(before, u.repo))) void refetchGraphReads(client);
  }, [data, client]);
  return data?.updates;
}

function useUpdateWrite(path: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (repo: string | null) => postJson(path, repo === null ? {} : { repo }),
    onSettled: () => client.invalidateQueries({ queryKey: [GRAPH_UPDATES] }),
  });
}

/** Starts the update of a repo's code graph, null in a project of one repo. */
export const useGraphUpdateStart = () => useUpdateWrite('graph/update');
/** Stops the running update of a repo. */
export const useGraphUpdateStop = () => useUpdateWrite('graph/update/stop');

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: Row,
  ) {
    super(typeof body['message'] === 'string' ? body['message'] : String(body['error'] ?? `HTTP ${status}`));
  }
}

let token: Promise<string> | null = null;

/** The token a change must carry; the server hands it only to a page on its own address. */
function writeToken(): Promise<string> {
  token ??= getJson<WriteToken>('token').then((t) => t.token, (error: unknown) => {
    token = null;
    throw error;
  });
  return token;
}

async function postWith(used: string, path: string, body: Row): Promise<Row> {
  const res = await fetch(`/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tmb-token': used },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Row;
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Whether a change was refused because what it changes moved on since the page read it. */
export const isStale = (error: unknown) => error instanceof ApiError && error.body['error'] === 'stale';

const listIn = <T>(error: unknown, key: string): T[] => (error instanceof ApiError && Array.isArray(error.body[key]) ? (error.body[key] as T[]) : []);

/** Whether an answer was not sent because the kept change it answers is no longer the one shown. */
export const isEditChanged = (error: unknown) => error instanceof ApiError && error.body['error'] === 'edit_changed';

/**
 * A field in conflict as the page asks about it: one the server refused, or one the page found itself, which may not name when or by whom `theirs` was changed.
 * One with a value saved here, on a local issue or in the user's own waiting edit, has no `token`.
 */
export type AskedConflict = Omit<FieldConflict, 'changedAt' | 'changedBy'> & Partial<Pick<FieldConflict, 'changedAt' | 'changedBy'>>;

/** The fields of a refused edit whose value on GitHub the person has to be asked about; none for any other error. */
export const conflictsIn = (error: unknown) => listIn<AskedConflict>(error, 'conflicts' satisfies keyof RefusedEdit);

/** The changes a refused edit left waiting for GitHub or for the person; none when it was not kept. */
export const keptIn = (error: unknown) => listIn<PendingChange>(error, 'pending' satisfies keyof RefusedEdit);

/** Whether a write was refused for what it holds: not because the issue changed elsewhere, and not kept as a waiting change. */
export const isRefusal = (error: unknown) => !isStale(error) && keptIn(error).length === 0;

const tokenRefused = (error: unknown) => error instanceof ApiError && error.status === 403 && error.body['error'] === 'forbidden';

/** Sends a change. The server makes a new token at each start, so a refused token is read again and the change sent once more. */
async function postJson(path: string, body: Row): Promise<Row> {
  const held = writeToken();
  try {
    return await postWith(await held, path, body);
  } catch (error) {
    if (!tokenRefused(error)) throw error;
    // Another change may have replaced the refused token already.
    if (token === held) token = null;
    return postWith(await writeToken(), path, body);
  }
}

const NOTICES = 'broadcasts';

export const useNoticeLimits = () => useApi<NoticeLimits>(NOTICES);

/** Sends a message of the user's to every session; with `replaces`, the active one it takes the place of ends in the same write. */
export function useNoticeSend() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (message: { text: string; replaces?: string }) => postJson(NOTICES, message),
    onSettled: () => void refetchRecordReads(client),
  });
}

/** Ends an active message of the user's. */
export function useNoticeEnd() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => postJson(`${NOTICES}/${id}/end`, {}),
    onSettled: () => void refetchRecordReads(client),
  });
}

/** Records a new issue as the user; a refusal comes back as the mutation's error. */
export function useIssueCreate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Row) => postJson('issues/new', body),
    onSuccess: () => void refetchRecordReads(client),
  });
}

export type IssueAction = 'edit' | 'comment' | 'close' | 'reopen';

const issueRead = (id: string) => `issues/${id}`;

/** The issue as its page last read it; undefined when it never did. */
const issueLastRead = (client: QueryClient, id: string): IssueRead | undefined => client.getQueryData<IssueDetail>([issueRead(id)]);

/** An issue with the user's edits of it that wait. */
type IssueRead = Pick<IssueDetail, 'issue' | 'pending'>;

/** One change of an issue as its page asks for it. */
export interface IssueWrite {
  /** The issue as the person was shown it when they made the change; left out for a comment, which replaces nothing. */
  over?: Row;
  /** `over` with the person's own waiting edits in place, where a form showed them those as its values. */
  opened?: Row;
  /** What the route takes, without the issue's `updated_at`. A field that `base` names is merged by the engine with what changed since. */
  change: Row;
  /** The kept changes this one answers or replaces, as the person was shown them. */
  answers?: readonly Pick<PendingChange, 'id' | 'field'>[];
}

/** Fields as a message names them: an issue's state goes under the sidebar's word for it and its status. */
const fieldWords = (fields: readonly string[]) => fields.map((field) => (field === 'state' ? 'status' : field)).join(', ');

/** Reads the issue now, for its page too. */
async function readIssue(client: QueryClient, id: string): Promise<IssueDetail> {
  const detail = await getJson<IssueDetail>(issueRead(id));
  client.setQueryData([issueRead(id)], detail);
  return detail;
}

/** What a write of issue `id` ends with: the reads that show what it changed. */
type ReadAgain = (client: QueryClient, id: string) => Promise<unknown>;

/** Ends once the record is read again after a write. Once the person left the issue's page nothing shows its read, and a choice still waiting is made over it. */
const readAfterWrite = (client: QueryClient, ...ids: string[]) => Promise.all([refetchRecordReads(client), ...ids.map((id) => client.refetchQueries({ queryKey: [issueRead(id)], type: 'inactive' }))]);

/** After one write of many: an open page of the issue reads it again, and a kept read of a closed page is dropped, so no later write is made over it. The lists wait for the last write. */
const rereadIssue: ReadAgain = (client, id) => {
  client.removeQueries({ queryKey: [issueRead(id)], exact: true, type: 'inactive' });
  return client.refetchQueries({ queryKey: [issueRead(id)], exact: true, type: 'active' });
};

/** Refuses an answer to a kept change that is no longer the one the person was shown, by a read made right before the answer is sent. */
async function refuseUnseenEdits(client: QueryClient, id: string, answers: NonNullable<IssueWrite['answers']>): Promise<void> {
  if (answers.length === 0) return;
  const detail = await readIssue(client, id);
  const gone = answers.filter((shown) => !detail.pending.some((change) => change.id === shown.id));
  if (gone.length > 0) throw new ApiError(409, { error: 'edit_changed', message: `Your edit changed elsewhere (${fieldWords(gone.map(({ field }) => field))}), so nothing was sent. This page now shows what waits.` });
}

/**
 * Those of `fields` whose value is no longer what the person was shown: changed elsewhere than on this page, or by another waiting edit of
 * theirs. In a form that opened on a waiting edit, that edit landing changes nothing.
 */
export function changedSinceShown(fields: readonly IssueFieldName[], { over = {}, opened }: Pick<IssueWrite, 'over' | 'opened'>, { issue, pending }: IssueRead): IssueFieldName[] {
  const changed = issueWrites(String(issue['id'])).changedElsewhere(fields, over, issue);
  if (opened === undefined) return changed;
  const isAsOpened = (field: IssueFieldName, values: Row) => sameValues(valuesOf(values, field), valuesOf(opened, field));
  return fields.filter((field) => (changed.includes(field) && !isAsOpened(field, issue)) || pending.some((kept) => kept.field === field && !isAsOpened(field, { [field]: kept.value })));
}

/** Refuses an edit that would take the place of the person's own waiting one, where that is neither the value theirs was made from nor the one they save. */
function refuseUnseenWaiting(change: Row, { pending }: IssueRead): void {
  const conflicts = Object.entries((change['base'] ?? {}) as Row).flatMap(([field, base]): AskedConflict[] => {
    const waiting = pending.find((kept) => kept.field === field);
    const mine = change[field] as PendingValue;
    if (waiting === undefined || [base, mine].some((known) => sameValues(valuesOf({ [field]: known }, field as IssueFieldName), valuesOf({ [field]: waiting.value }, field as IssueFieldName)))) return [];
    return [{ field, mine, theirs: waiting.value, changedAt: waiting.askedAt }];
  });
  if (conflicts.length > 0) throw new ApiError(409, { error: 'conflict', message: `Another edit of yours waits (${fieldWords(conflicts.map(({ field }) => field))}), so nothing was sent.`, conflicts });
}

const MOST_SENDS = 3;

/**
 * Sends an edit that `changeOver` makes over a read of its own, so an issue that moved on in between is read and the edit made and sent again.
 * Nothing is sent, and the answer is empty, where it makes none.
 */
async function sendOverOwnRead(client: QueryClient, id: string, changeOver: (read: IssueDetail) => Row | null): Promise<Row> {
  for (let sends = 1; ; sends += 1) {
    const read = await readIssue(client, id);
    const change = changeOver(read);
    if (change === null) return {};
    try {
      const answer = await postJson(`${issueRead(id)}/edit`, { updated_at: read.issue['updated_at'], ...change });
      if (answer['issue']) issueWrites(id).landed(read.issue, change, answer['issue'] as Row);
      return answer;
    } catch (error) {
      if (!isStale(error) || sends === MOST_SENDS) throw error;
    }
  }
}

/**
 * Sends one change of an issue, unless what it replaces is no longer what the person was shown: a value of the issue, or a kept change.
 * A value on GitHub they chose to replace goes by its token, which the server checks, and one that names its base is merged there.
 * Ends once the record is read again.
 */
async function sendIssueChange(client: QueryClient, id: string, action: IssueAction, write: IssueWrite, readAgain: ReadAgain = readAfterWrite): Promise<Row> {
  const { over, change, answers = [] } = write;
  const writes = issueWrites(id);
  const path = `${issueRead(id)}/${action}`;
  try {
    if (over === undefined) return await postJson(path, change);
    await refuseUnseenEdits(client, id, answers);
    const sets = action === 'edit' ? change : { state: action };
    const settledThere = [change['replace_remote'], change['base']].flatMap((named) => Object.keys((named as Row | undefined) ?? {}));
    const replaced = fieldsSetBy(sets).filter((field) => !settledThere.includes(field));
    const refuseUnseenValues = (now: IssueRead) => {
      const changed = changedSinceShown(replaced, write, now);
      if (changed.length > 0) throw new ApiError(409, { error: 'stale', message: `Changed elsewhere since you were shown it (${fieldWords(changed)}), so nothing was sent.` });
    };
    if (change['base'] !== undefined) {
      return await sendOverOwnRead(client, id, (read) => {
        refuseUnseenValues(read);
        refuseUnseenWaiting(change, read);
        return change;
      });
    }
    const read = replaced.length > 0 || answers.length > 0 ? issueLastRead(client, id) : undefined;
    const now = read ?? { issue: { ...over, updated_at: writes.current(String(over['updated_at'])) }, pending: [] };
    refuseUnseenValues(now);
    const answer = await postJson(path, { updated_at: now.issue['updated_at'], ...change });
    if (answer['issue']) writes.landed(now.issue, sets, answer['issue'] as Row);
    return answer;
  } finally {
    await readAgain(client, id);
  }
}

/**
 * Sends what the person added to and removed from a list, over the list the record holds now: another change to it stands beside theirs.
 * Nothing is sent where the record holds the choice already, unless a kept change of the list still asks for another one.
 */
async function sendListChoice(client: QueryClient, id: string, field: ChoiceFieldName, choice: ListChoice, readAgain: ReadAgain = readAfterWrite): Promise<void> {
  try {
    await sendOverOwnRead(client, id, ({ issue, pending }) => {
      const held = valuesOf(issue, field);
      const values = valuesToSend(choice, held);
      return sameValues(values, held) && !pending.some((kept) => kept.field === field) ? null : { [field]: values };
    });
  } finally {
    await readAgain(client, id);
  }
}

/** A single value a change sets on one of several issues, by the fields the edit takes. */
export type SetValue = { state: string; status: string } | { type: string } | { priority: string } | { milestone: string };

/** Sets a value on `issue`, a list's row as the person was shown it, in the line of its page: over a read made right before, as no page keeps the row's own up to date. Nothing is sent where the record holds the value already, unless a kept change still asks for another one. */
export const sendRowValue = (client: QueryClient, issue: Row, change: SetValue): Promise<unknown> => {
  const id = String(issue['id']);
  return issueWrites(id).run(async () => {
    const now = await readIssue(client, id);
    const isHeld = (field: IssueFieldName) => sameValues(valuesOf(change, field), valuesOf(now.issue, field)) && !now.pending.some((kept) => kept.field === field);
    if (fieldsSetBy(change).every(isHeld)) return rereadIssue(client, id);
    return sendIssueChange(client, id, 'edit', { over: issue, change }, rereadIssue);
  });
};

/** Sends what the person added to and removed from a list of the issue `id`, a list's row, in the line of its page. */
export const sendRowList = (client: QueryClient, id: string, field: ChoiceFieldName, choice: ListChoice): Promise<unknown> => issueWrites(id).run(() => sendListChoice(client, id, field, choice, rereadIssue));

/** Changes an issue, once the writes of its page asked for before have ended. `onRefused` is told of each refused change, with what was asked, once the page has read the record again, also when a later change was sent meanwhile. */
export function useIssueWrite(id: string, action: IssueAction, onRefused?: (error: Error, write: IssueWrite) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (write: IssueWrite) => issueWrites(id).run(() => sendIssueChange(client, id, action, write)),
    onError: (error, write) => onRefused?.(error, write),
  });
}

/** Sends `body` in the line of writes `line`, a page's issue or pull request, and ends once the page, and the reads kept of `issueIds`, read the record again. */
async function postInLine<T>(client: QueryClient, line: string, path: string, body: Row, result: string, issueIds: readonly string[] = [line]): Promise<T> {
  return issueWrites(line).run(async () => {
    try {
      return (await postJson(path, body))[result] as T;
    } finally {
      await readAfterWrite(client, ...issueIds);
    }
  });
}

/** Answers edits somebody else made on GitHub, each by itself, in the line of the page of `id`. */
export function useRemoteEditAnswers(id: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: (answers: readonly RemoteEditAnswer[]) => postInLine<AnsweredRemoteEdit[]>(client, id, 'remote-edits/answer', { answers }, 'answers' satisfies keyof AnsweredRemoteEdits) });
}

/** Answers edited titles of several issues in one call. */
export function useEditedTitleAnswers() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (answered: readonly { issueId: string; answer: RemoteEditAnswer }[]) =>
      postInLine<AnsweredRemoteEdit[]>(client, 'edited-titles', 'remote-edits/answer', { answers: answered.map(({ answer }) => answer) }, 'answers' satisfies keyof AnsweredRemoteEdits, answered.map(({ issueId }) => issueId)),
  });
}

/** Confirms the outcomes somebody else ticked on issue `id`, by the ids of its `ticks_to_confirm`. */
export function useTicksConfirm(id: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: (ids: readonly string[]) => postInLine<ConfirmedTicks[]>(client, id, 'ticks/confirm', { ids }, 'confirmed' satisfies keyof AnsweredTicks) });
}

export interface IssueChoices {
  of: (field: ChoiceFieldName) => FieldChoice;
  /** What the field's menu shows as chosen. */
  chosen: (field: ChoiceFieldName) => string[];
  /** Takes the values chosen for a field; `isList` for one that holds several. */
  choose: (field: ChoiceFieldName, values: string[], isList: boolean) => void;
}

/** The choices made in an issue's sidebar: each is taken at once and saved in its turn, a list's over what the record holds by then. `onRefused` is as for `useIssueWrite`. */
export function useIssueChoices(issue: Row, onRefused?: (error: Error) => void): IssueChoices {
  const client = useQueryClient();
  const id = String(issue['id']);
  const writes = issueWrites(id);
  // The query client tells the page of a new read a moment after it holds it: a choice's end told before that would show the old value again.
  const subscribe = useCallback((listener: () => void) => writes.subscribe(notifyManager.batchCalls(listener)), [writes]);
  useSyncExternalStore(subscribe, writes.snapshot, writes.snapshot);
  useEffect(() => () => writes.forgetOutcomes(), [writes]);

  const send = async (field: ChoiceFieldName, choice: Choice) => {
    try {
      if (isListField(field)) await sendListChoice(client, id, field, choice);
      else await sendIssueChange(client, id, 'edit', { over: choice.over, change: { [field]: choice.values[0] ?? '' } });
    } catch (error) {
      onRefused?.(error as Error);
      throw error;
    }
  };
  return {
    of: (field) => writes.choice(field),
    chosen: (field) => writes.chosen(field, issue),
    choose: (field, values, isList) => writes.choose(field, { values, over: issue, isList, staysInMenu: isRefusal, send: (choice) => send(field, choice) }),
  };
}

/** Records a new milestone as the user; a refusal comes back as the mutation's error. */
export function useMilestoneCreate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Row) => postJson('milestones/new', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** One change to a milestone, from the `updated_at` the page read; `fields` are those an edit sends. */
export interface MilestoneChange {
  id: string;
  updated_at: string;
  action: 'edit' | 'close' | 'reopen';
  fields?: Partial<Pick<Milestone, 'title' | 'description'>> & { due_on?: string };
}

/** Changes a milestone; a refused change also reads the record again, so a stale page shows what it missed. */
export function useMilestoneWrite() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, updated_at, action, fields }: MilestoneChange) => postJson(`milestones/${id}/${action}`, { updated_at, ...fields }),
    onSettled: () => refetchRecordReads(client),
  });
}

/** What a link names besides the issue that holds it. */
export interface IssueLinkChange {
  kind: IssueLinkKind;
  target: string;
  stage?: string;
}

/** Adds or removes a link on `holder`, the issue at the link's own end, as the page read it, in the line of the page of issue `id`. */
export function useIssueLinkWrite(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ holder, ...change }: { holder: Row | LinkedIssue; link: IssueLinkChange[] } | { holder: Row | LinkedIssue; unlink: IssueLinkChange[] }) =>
      issueWrites(id).run(() => sendIssueChange(client, String(holder.id), 'edit', { over: { ...holder }, change })),
  });
}

/** What a pin names: the kind of row, such as a run or a check run on Runs & Gates, and its id. */
export interface PinRef {
  kind: string;
  id: string;
}

const sendPin = (list: PinList, pin: boolean, ref: PinRef) => postJson(`pins/${list}/${pin ? 'pin' : 'unpin'}`, { kind: ref.kind, id: ref.id });

/** Pins or unpins the issue `id`, a list's row, in the line of its page. */
export const sendRowPin = (id: string, pin: boolean): Promise<unknown> => issueWrites(id).run(() => sendPin('issues', pin, { kind: 'issue', id }));

/** Pins or unpins a row of `list`; a refusal, such as a pin past the cap, comes back as the mutation's error. */
export function usePinWrite(list: PinList) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ pin, ref }: { pin: boolean; ref: PinRef }) => sendPin(list, pin, ref),
    onSettled: () => refetchRecordReads(client),
  });
}

/** Saves the whole label list, or with a null `list` removes the project's own; `read` is the list the page read, so a list changed since is refused, never overwritten. */
export function useLabelsSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { list: LabelList | null; read: LabelList }) => postJson('labels', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** Saves the whole list of types, or with a null `list` removes the project's own; `read` is the list the page read, as for the labels. */
export function useTypesSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { list: ProjectTypes['list'] | null; read: ProjectTypes['list'] }) => postJson('types', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** Saves the whole list of what tmb sends; `read` is the list the page read, as for the labels. */
export function useSyncSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { push: SyncPush[]; read: SyncPush[] }) => postJson('sync', body),
    onSuccess: () => refetchRecordReads(client),
  });
}

/** GET /api/theme: the project's Theme settings, each its own value or its default. */
export const readTheme = () => getJson<ThemeValues>('theme');

/** Saves one Theme setting to the project; a refusal comes back in the server's words, and no answer in the page's own. */
export async function saveTheme(key: ThemeSettingName, value: string): Promise<void> {
  try {
    await postJson('theme', { key, value });
  } catch (error) {
    throw error instanceof ApiError ? error : new Error('the dashboard server did not answer');
  }
}

