// The user's choice of what tmb sends to GitHub: its words, and what a save asks the user before it is made.
import type { ProjectSync, QueuedPost, RepoSync, SyncPush } from '../../api/index.ts';
import type { SaveQuestion } from '../labels/index.ts';

type PostKind = QueuedPost['kind'];

export const KIND_WORDS: Readonly<Record<SyncPush, { name: string; sends: string }>> = {
  fields: { name: 'Field changes', sends: 'Your changes to the labels, type, assignees and priority of an issue on GitHub.' },
  issues: { name: 'New issues', sends: 'Each issue written in tmb from then on. An older local issue goes up only when you edit it, with its whole text.' },
  notes: { name: 'Notes', sends: 'Each note written from then on, as a comment on its issue on GitHub.' },
  decisions: { name: 'Decisions', sends: 'Each decision written from then on, as a comment on its issue on GitHub.' },
};

/** What goes to GitHub outside this choice: the engine writes these fields of the user's edit at once, and asks no setting. */
export const ALWAYS_SENT = "Your changes to the title, text, milestone and state of an issue on GitHub are sent there as you make them, whatever is chosen here and even while sync is off.";

export const POST_WORD: Readonly<Record<PostKind, string>> = { issues: 'issue', notes: 'note', decisions: 'decision' };

const isPosted = (kind: SyncPush): kind is PostKind => kind !== 'fields';
const joined = (words: readonly string[], last: 'and' | 'or' = 'and') => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}`);

export const isSameChoice = (a: readonly SyncPush[], b: readonly SyncPush[]) => a.length === b.length && a.every((kind) => b.includes(kind));

/** The choice with `kind` turned on or off, in the order of `kinds`. */
export const withKind = (kinds: readonly SyncPush[], push: readonly SyncPush[], kind: SyncPush, on: boolean): SyncPush[] => kinds.filter((each) => (each === kind ? on : push.includes(each)));

/** Every queued post that is dropped once the kinds `isOff` names are not sent: those of such a kind, and the notes and decisions that wait with a dropped issue. One being sent is not dropped. */
function droppedPosts(posts: readonly QueuedPost[], isOff: (kind: PostKind) => boolean): QueuedPost[] {
  const droppable = posts.filter((post) => post.follows_project && post.state !== 'sending');
  const issues = new Set(droppable.filter((post) => post.kind === 'issues' && isOff(post.kind)).map((post) => post.issue_id));
  return droppable.filter((post) => isOff(post.kind) || issues.has(post.issue_id));
}

/** What a save of `next` asks first: what posting means for each kind it turns on, and how many posts it drops; null when it asks nothing. */
export function saveQuestion(data: Pick<ProjectSync, 'push' | 'posts'>, next: readonly SyncPush[]): SaveQuestion | null {
  const lines: string[] = [];
  const on = next.filter(isPosted).filter((kind) => !data.push.includes(kind));
  if (on.length > 0) {
    lines.push(
      `From now on, each new ${joined(on.map((kind) => POST_WORD[kind]))} written in tmb, by you or by an agent in its own words, is posted on GitHub under the account gh is signed in as.`,
      'A public repo shows it to anyone.',
      'An @name in it notifies that person.',
    );
  }
  const dropped = droppedPosts(data.posts, (kind) => data.push.includes(kind) && !next.includes(kind));
  if (dropped.length > 0) {
    const counts = (Object.keys(POST_WORD) as PostKind[]).flatMap((kind) => {
      const count = dropped.filter((post) => post.kind === kind).length;
      return count === 0 ? [] : [`${count} ${POST_WORD[kind]}${count === 1 ? '' : 's'}`];
    });
    lines.push(`${joined(counts)} waiting or refused will be dropped at the next sync: ${dropped.length === 1 ? 'it stays' : 'they stay'} in tmb and ${dropped.length === 1 ? 'is' : 'are'} not posted.`);
    if (dropped.some((post) => next.includes(post.kind))) lines.push('A note or decision on a dropped issue is dropped with it.');
  }
  return lines.length === 0 ? null : { lines };
}

/** Why nothing, or no post, is sent whatever is chosen, and the setting that turns it on; null while sync and its issues are on. */
export function offLine({ sync_off, issues_off }: Pick<ProjectSync, 'sync_off' | 'issues_off'>): string | null {
  if (sync_off) return `Sync is off, so nothing chosen here is sent to GitHub. To turn it on, set sync.enabled = true${issues_off ? ' and sync.issues.enabled = true' : ''} in config.toml.`;
  if (issues_off) return 'Issue sync is off, so no issue, note or decision is posted, whatever is chosen here. To turn it on, set sync.issues.enabled = true in config.toml.';
  return null;
}

/** What a repo with its own choice sends. */
export function repoLine({ repo, push, sync_off, issues_off }: RepoSync): string {
  if (sync_off) return `${repo} sends none of these, as its sync is off.`;
  const sent = push.filter((kind) => !issues_off || !isPosted(kind));
  const words = sent.length === 0 ? 'none of these' : joined(sent.map((kind) => KIND_WORDS[kind].name.toLowerCase()));
  return `${repo} sends ${words}${issues_off ? ', as its issue sync is off' : ''}.`;
}

const HELD_BY: Readonly<Record<NonNullable<QueuedPost['held_by']>, string>> = { sync: 'It waits until sync is on.', issues: 'It waits until issue sync is on.' };
const STATE_REASON: Readonly<Record<QueuedPost['state'], string>> = {
  refused: 'GitHub refused it.',
  waiting: 'It goes up at the next sync, unless a setting holds it back.',
  sending: "It is being posted, or GitHub's answer never came.",
};

/** What becomes of each queued post under the saved choice `push`, else why it is where it is, in the engine's words when it gave some. */
export function reasonsOf({ push, posts }: Pick<ProjectSync, 'push' | 'posts'>): string[] {
  const isOff = (kind: PostKind) => !push.includes(kind);
  const dropped = new Set(droppedPosts(posts, isOff));
  return posts.map((post) => {
    if (dropped.has(post)) {
      return isOff(post.kind)
        ? `${KIND_WORDS[post.kind].name} are no longer sent, so it is dropped at the next sync and stays in tmb.`
        : 'New issues are no longer sent, so it is dropped with its issue at the next sync and stays in tmb.';
    }
    if (post.state === 'waiting' && post.held_by !== null) return HELD_BY[post.held_by];
    return post.why ?? STATE_REASON[post.state];
  });
}
