// The syncer: what changed on each repo's remote since the last read, folded into the record as
// events by tmb's syncer (trustmybot/tmb#70). A poll only reads the remote. The one write is a
// change to a mirrored issue that the engine asks for before it records the change.
import { issueRepoOf } from "../engine/index.ts";
import { readItem, readRemote } from "./reader.ts";
import type { ItemKind } from "./github.ts";
import { askThroughGh } from "./transport.ts";
import type { ItemAnswer, Kept, ReadAnswer } from "./types.ts";

export { LISTS, NOTHING_KEPT } from "./types.ts";
export type { Cannot, Changes, DetailsAnswer, ItemAnswer, Kept, ListKept, ListName, ReadAnswer, RemoteComment, RemoteDetails, RemoteIssue, RemoteItem, RemoteMilestone, RemotePullRequest } from "./types.ts";
export { FLOOR_MS, FULL_PASS_MS, readDetails, readItem, readRemote } from "./reader.ts";
export type { ReadOptions } from "./reader.ts";
export { readListsThroughGh, readRemoteLists, type RemoteListsAnswer } from "./lists.ts";
export { keepRemoteLists, keptRemoteLists, REMOTE_LISTS_ROW } from "../engine/index.ts";
export { remoteName } from "./github.ts";
export { askThroughGh, sendThroughGh } from "./transport.ts";
export { remoteIssueWriter, writeIssue } from "./writer.ts";
export { lacksProjectScope, PROJECT_SCOPE_ROW } from "./project-scope.ts";
export { PULL_REQUEST_LINKS_ROW } from "./pull-request-links.ts";
export { BACKFILL_KINDS, type BackfillOptions, type BackfillOutcome, type LinkCount, CHANGE_ACCOUNTS_ROW, declineBackfill, GITHUB_FIELDS_ROW, listBackfills, runBackfill } from "./backfill.ts";
export { Folder, type FoldCount, syncerActor, UNTITLED } from "./fold.ts";
export { type BriefSync, FETCH_ROW, FETCH_TIMEOUT_MS, type FetchGit, fetchThroughGit, foldPullRequest, GONE_CHECKS_MAX, SETTINGS_ROW, keptOf, listsSynced, LOOKUP_WAIT_MS, type PullRequestFold, remoteIssueReader, type SyncOptions, type SyncOutcome, syncBriefly, syncProject, syncTrigger } from "./sync.ts";
export {
  type GhListen,
  type GhListenHandlers,
  LISTENED_EVENTS,
  listenArgs,
  LISTENER_CHECK_MS,
  LISTENER_LOG,
  LISTENER_MAX_MS,
  LISTENER_ROW,
  type ListenerControlOptions,
  type ListenerEnd,
  listenerId,
  type ListenerStart,
  listenThroughGh,
  renewListener,
  runListener,
  type RunListenerOptions,
  type SpawnListener,
  spawnDetached,
  startListener,
  stopListener,
} from "./listener.ts";
export { copyPrices, type CopyPricesOptions, type PriceCopy, startPriceCopy, type StartPriceCopyOptions } from "./price-copy.ts";
export { PRICE_FILE_URL, type PriceFileAnswer, readPriceFile, type ReadPriceFileOptions } from "./price-file.ts";
export type { Answer, Ask, Change, Request, Send } from "./transport.ts";
export type { ItemKind, Repo } from "./github.ts";

/**
 * Reads the remote the project's issues come from, through the user's own `gh`: `issueRemote` is
 * the project's issue_remote (issueRemoteOf), null for origin.
 */
export function readProjectRemote(projectDir: string, issueRemote: string | null, kept: Kept, options: { now?: Date; force?: boolean; pageLimit?: number } = {}): Promise<ReadAnswer> {
  return readRemote({ repo: issueRepoOf(projectDir, issueRemote), kept, ask: askThroughGh(projectDir), ...options });
}

/** Asks the remote the project's issues come from for one item directly, to learn whether it is gone. */
export async function readProjectItem(projectDir: string, issueRemote: string | null, kind: ItemKind, number: number, now?: Date): Promise<ItemAnswer> {
  const repo = issueRepoOf(projectDir, issueRemote);
  if (repo === null) return { ok: false, cannot: "not_github", why: issueRemote === null ? "origin names no GitHub repository" : `issue_remote ${issueRemote} names no GitHub repository`, waitUntil: null };
  return readItem({ repo, ask: askThroughGh(projectDir), kind, number, now });
}
