// Where Codex keeps a thread's rollout, and when the thread last did something: the last write of its newest page. The first
// page is <Codex home>/sessions/<year>/<month>/<day>/rollout-<start time>-<thread id>.jsonl, a subagent being a thread of its
// own whose id is the agent_id its hooks name. An edit of a sent message starts another, the same name with _<page id> after the thread's id.
import path from "node:path";
import type { ActivityTarget } from "../../engine/index.ts";
import { entriesIn, type HostEnv, hostFolder, isFileNameId, lastWrite, oncePerRead } from "../common/index.ts";

const SESSIONS = "sessions";

/** The folders of `dir` by name, newest date first. */
const datedFolders = (dir: string): string[] =>
  entriesIn(dir)
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dir, entry.name))
    .sort()
    .reverse();

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const ROLLOUT_ID = new RegExp(`^${UUID}$`);
const PAGE_NAME = new RegExp(`^(.*)_(${UUID})\\.jsonl$`);
const THREAD_STEM = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)$/;

/** A rollout's name without its page id and extension, and that id, null for a thread's first page; null when the name is no rollout's. */
export function rolloutNameOf(leaf: string): { stem: string; pageId: string | null } | null {
  if (!leaf.startsWith("rollout-") || !leaf.endsWith(".jsonl")) return null;
  const page = PAGE_NAME.exec(leaf);
  return { stem: page?.[1] ?? leaf.replace(/\.jsonl$/, ""), pageId: page?.[2] ?? null };
}

type Page = { threadId: string; pageId: string | null; file: string };

function pageAt(file: string): Page | null {
  const name = rolloutNameOf(path.basename(file));
  const threadId = THREAD_STEM.exec(name?.stem ?? "")?.[1];
  return name === null || threadId === undefined ? null : { threadId, pageId: name.pageId, file };
}

/** Every page of every thread under the sessions folder, newest day first. */
function pagesIn(sessions: string): Page[] {
  const days = datedFolders(sessions).flatMap(datedFolders).flatMap(datedFolders);
  return days.flatMap((day) => entriesIn(day).flatMap((entry) => pageAt(path.join(day, entry.name)) ?? []));
}

const pagesOnce = oncePerRead(pagesIn);

/** Where a page stands among its thread's. A page id is a time-ordered UUID; the time in the name is local, so a clock change could misorder it. */
const orderOf = ({ pageId }: Page): string => pageId ?? "";

/** The pages of the thread `threadId` in order, its first one first; of a page found on two days, the newest day's. */
function pagesOf(threadId: string, sessions: string): Page[] {
  const pages = new Map<string, Page>();
  for (const page of pagesOnce(sessions)) {
    if (page.threadId === threadId && !pages.has(orderOf(page))) pages.set(orderOf(page), page);
  }
  return [...pages.values()].sort((a, b) => (orderOf(a) < orderOf(b) ? -1 : 1));
}

/** The files of the thread's pages up to the one at `file`, in order. A first page is alone, so a thread with no edit costs no folder scan. */
export function pagesUpTo(file: string): string[] {
  const own = pageAt(file);
  const sessions = path.resolve(path.dirname(file), "..", "..", "..");
  if (own === null || own.pageId === null || path.basename(sessions) !== SESSIONS) return [file];
  const earlier = pagesOf(own.threadId, sessions).filter((page) => orderOf(page) < orderOf(own));
  return [...earlier.map((page) => page.file), file];
}

/** The threads other than the one whose rollout is at `file` that began on its first page's day or later, by id, each with its pages in order; none when `file` is in no sessions folder. */
export function laterThreads(file: string): Map<string, string[]> {
  const own = pageAt(file);
  const sessions = path.resolve(path.dirname(file), "..", "..", "..");
  if (own === null || path.basename(sessions) !== SESSIONS) return new Map();
  const firstDay = path.dirname(pagesUpTo(file)[0]!);
  const pages = pagesOnce(sessions).filter((page) => page.threadId !== own.threadId && path.dirname(page.file) >= firstDay);
  return new Map([...Map.groupBy(pages, (page) => page.threadId)].map(([id, of]) => [id, of.sort((a, b) => (orderOf(a) < orderOf(b) ? -1 : 1)).map((page) => page.file)]));
}

/** The newest page of the thread `threadId`, the one Codex writes now; null when none is found. */
export function rolloutOf(threadId: string, env: HostEnv = process.env): string | null {
  if (!isFileNameId(threadId)) return null;
  return pagesOf(threadId, path.join(hostFolder(env, "CODEX_HOME", ".codex"), SESSIONS)).at(-1)?.file ?? null;
}

/** The time of the subagent's thread, or of the session's own thread for no subagent; null when no rollout is found. */
export function lastActivityOf({ hostSessionId, hostAgentId }: ActivityTarget, env: HostEnv = process.env): Date | null {
  const rollout = rolloutOf(hostAgentId ?? hostSessionId, env);
  return rollout === null ? null : lastWrite([rollout]);
}
