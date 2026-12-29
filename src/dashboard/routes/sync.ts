// The Sync card's read and write: what the project sends to GitHub, `sync.issues.push`, with what is queued to go,
// and the user's edit of that list, written through the engine's own setting write.
import { type Actor, dropPostsNotNamed, kindLeft, listPosts, type PendingPostItem, type PostKind, readSettings, type Settings, settingsOf, type Store, SYNC_VALUES, syncOf, workingRepos, writeSetting } from "../../engine/index.ts";
import type { ProjectSync, QueuedPost, SyncSends } from "../answers/index.ts";
import { HttpError, type Json } from "../http/index.ts";
import { inEnginesWords } from "./setting-refusal.ts";

/** The kind of a post as the setting names it. */
const settingKind = (kind: PendingPostItem["post"]["kind"]): PostKind => `${kind}s`;

/** What the project chose to send, whether sync or its issues being off holds it back, the working repos whose own settings change that, and the queued posts, the refused first. */
export function syncChoice(store: Store): ProjectSync {
  return inEnginesWords(() => {
    const settings = readSettings(store);
    const project = sendsOf(settings);
    return {
      kinds: SYNC_VALUES.issues.push,
      ...project,
      own_repos: workingRepos(settings.repos ?? {})
        .map((repo) => ({ repo, follows_project: followsProject(settings, repo), ...sendsOf(settingsOf(settings, repo)) }))
        .filter((own) => !own.follows_project || offOf(own) !== offOf(project)),
      // The dashboard is the user's own page, so a stranger's title is shown, as `tmb sync pending` shows it at a terminal.
      posts: listPosts(store, { withhold: false, settings }).map(({ issue, post }) => {
        const kind = settingKind(post.kind);
        const left = kindLeft(settings, issue.repo, kind) !== null;
        return {
          kind,
          state: post.state as QueuedPost["state"],
          why: post.why ?? null,
          asked_at: post.askedAt,
          issue_id: issue.id,
          issue_title: issue.title,
          follows_project: followsProject(settings, issue.repo),
          left,
          // The syncer drops a post whose kind has left also while sync is off.
          held_by: left ? null : offOf(sendsOf(settingsOf(settings, issue.repo))),
        };
      }),
    };
  });
}

/**
 * Writes `body.push` whole as what the project sends, unless the list in force is no longer `body.read`, the one the page read. Posts of a kind
 * not sent are dropped before the write as well as after it, so a kind this save turns on publishes nothing that waited from before.
 */
export function saveSyncChoice(store: Store, actor: Actor, body: Json): { changed: boolean } {
  const { push, read } = body;
  if (push === undefined || read === undefined) throw new HttpError(400, "invalid_input", "send the whole list of what tmb sends as push, and the list the page read as read");
  return inEnginesWords(() =>
    store.transaction(() => {
      const settings = readSettings(store);
      if (!Bun.deepEquals(sendsOf(settings).push, read)) {
        throw new HttpError(409, "stale", "what tmb sends changed since this page read it; discard the draft to see the change");
      }
      const isEmpty = Array.isArray(push) && push.length === 0;
      const issues = { ...settings.sync?.issues, ...(isEmpty ? {} : { direction: "bidirectional" }), push };
      dropPostsNotNamed(store);
      const changed = writeSetting(store, actor, "sync", { ...settings.sync, issues });
      dropPostsNotNamed(store);
      return { changed };
    }),
  );
}

/** What these settings send once sync is on, and what is off. */
function sendsOf({ sync }: Settings): SyncSends {
  const { push, enabled } = syncOf({ sync: { ...sync, enabled: true } }).issues;
  return { push, sync_off: sync?.enabled === false, issues_off: !enabled };
}

/** What is off and keeps posts waiting: sync, else its issues. */
const offOf = ({ sync_off, issues_off }: SyncSends): QueuedPost["held_by"] => (sync_off ? "sync" : issues_off ? "issues" : null);

/** Whether the project's list is the one in force for `repo`: a repo's own list replaces it, and its own `pull` sends nothing. */
function followsProject(settings: Settings, repo: string | null): boolean {
  const own = repo === null ? undefined : settings.repos?.[repo];
  return own === undefined || own.exempt === true || (own.sync?.issues?.push === undefined && own.sync?.issues?.direction !== "pull");
}
