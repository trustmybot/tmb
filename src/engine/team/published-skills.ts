// A published skill (trustmybot/tmb#112, docs/flows/4_EXTENDING.md "A published skill from git"): a
// folder holding a SKILL.md in a git repository. The user vets it, which reads only; it is then fetched
// as a draft (skill-drafts.ts) at the commit the vet showed, and never installed from its address. tmb
// fetches it with git into a temporary folder. An installed one's source is `<url>#<path>@<sha>`.
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitFailure, runGit, runningName, GIT_ENV, withoutCredentials } from "../platform/index.ts";
import { ValueError } from "../record/index.ts";
import { isSkillName, shellWord } from "./project-skills.ts";
import { filesOf, isLink, type ProjectSkillHost, type SkillFileEntry } from "./skill-copies.ts";

/** Where a published skill is: its repository, the folder in it ("" for the root), and the commit. */
export type PublishedSkillSource = { url: string; path?: string; commit: string };

/** The same, settled: the url without credentials, the folder ("" for the root) and the full sha. */
export type SkillOrigin = { url: string; path: string; commit: string };

/** What a vet reports: nothing is recorded or copied. */
export type PublishedSkillVet = {
  /** How far tmb vouches for the source: `unlisted`, as no registry lists it. */
  tier: "unlisted";
  name: string;
  url: string;
  /** The folder in the repository; "" for its root. */
  path: string;
  /** The full sha the ref resolved to. */
  commit: string;
  files: SkillFileEntry[];
  /** The frontmatter's `allowed-tools` as written; null when it has none. */
  allowedTools: string | null;
  /** The command that makes a draft of it, pinned to the commit. */
  draft: string;
};

/** A full commit sha, SHA-1 or SHA-256, as a draft is pinned to. */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** git never asks for a password on a terminal here: a source that needs one fails with git's error. */

/** The source an installed published skill is recorded under, with no credentials of its address. */
export function publishedSkillSource(url: string, folder: string, commit: string): string {
  return `${withoutCredentials(url)}#${folder}@${commit}`;
}

/** The repository's address, the folder in it and the commit of a recorded source; null for one that names none, such as a project skill's. */
export function publishedSourceOf(source: string): SkillOrigin | null {
  const at = source.lastIndexOf("@");
  const hash = source.lastIndexOf("#", at);
  return at === -1 || hash === -1 ? null : { url: source.slice(0, hash), path: source.slice(hash + 1, at), commit: source.slice(at + 1) };
}

/** The command that makes a draft of a published skill, without the credentials of its address; `<sha>` where no commit is known. */
export function draftCommandOf({ url, path: folder, commit }: { url: string; path?: string; commit?: string }): string {
  const place = folder === undefined || folder === "" ? [] : ["--path", shellWord(folder)];
  return [runningName(), "skill", "draft", "--from", shellWord(withoutCredentials(url)), ...place, "--commit", commit === undefined ? "<sha>" : shellWord(commit)].join(" ");
}

function urlOf(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") throw new ValueError("a published skill needs the git url of its repository, as --from <url>");
  if (trimmed.startsWith("-")) throw new ValueError(`a git url does not start with "-", got ${JSON.stringify(url)}`);
  return trimmed;
}

/** The folder in the repository with `/` separators and no leading or trailing one; "" for the root. Refuses one that leaves the repository. */
function folderOf(folder: string | undefined): string {
  if (folder === undefined) return "";
  const parts = folder.replaceAll("\\", "/").split("/").filter((part) => part !== "" && part !== ".");
  if (folder.startsWith("/") || parts.includes("..")) throw new ValueError(`--path is a folder inside the repository, got ${JSON.stringify(folder)}`);
  return parts.join("/");
}

function commitOf(commit: string): string {
  const sha = commit.trim().toLowerCase();
  if (!FULL_SHA.test(sha)) throw new ValueError(`--commit is the full commit sha the vet printed, got ${JSON.stringify(commit)}`);
  return sha;
}

/**
 * Fetches `ref` of `url`, one commit deep, into the empty folder `dir`, checks it out, and returns
 * the full sha it resolved to. Refuses with git's error when the fetch fails.
 */
function fetchCommit(dir: string, url: string, ref: string): string {
  const env = { ...GIT_ENV, GIT_DIR: path.join(dir, ".git"), GIT_WORK_TREE: dir };
  const git = (args: string[], what: string) => {
    const result = runGit(dir, args, env);
    if (!result.ok) throw new ValueError(`${what} failed: ${gitFailure(result)}`);
    return result.stdout;
  };
  git(["init", "-q"], "preparing a folder to fetch into");
  git(["fetch", "-q", "--depth", "1", "--no-tags", url, ref], `fetching ${ref} from ${withoutCredentials(url)}`);
  const commit = git(["rev-parse", "--verify", "FETCH_HEAD^{commit}"], `resolving ${ref}`);
  git(["-c", "advice.detachedHead=false", "checkout", "-q", "--detach", commit], `checking out ${commit}`);
  return commit;
}

/** The frontmatter of a SKILL.md as YAML fields; refuses a file with none. */
function frontmatterOf(text: string, shown: string): Record<string, unknown> {
  const lines = text.split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") throw new ValueError(`${shown} has no frontmatter; a skill opens with a --- line, its name and description, and a closing --- line`);
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) throw new ValueError(`${shown}'s frontmatter is not closed with a --- line`);
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(lines.slice(1, end).join("\n"));
  } catch (error) {
    throw new ValueError(`${shown}'s frontmatter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ValueError(`${shown}'s frontmatter is not a set of \`key: value\` fields`);
  return parsed as Record<string, unknown>;
}

/** `allowed-tools` as written: a text as it is, a list as its items separated by spaces; null when absent. */
function allowedToolsOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(String).join(" ");
  return String(value);
}

/**
 * Refuses a `--path` that is a link or goes through one: a committed link could point at a folder
 * outside the repository, whose files the vet would list and the draft copy (Edge case 7).
 */
function refuseLinkedFolder(root: string, folder: string): void {
  const parts = folder === "" ? [] : folder.split("/");
  for (let index = 1; index <= parts.length; index += 1) {
    const shown = parts.slice(0, index).join("/");
    const full = path.join(root, ...parts.slice(0, index));
    if (isLink(full)) throw new ValueError(`${shown} is a link; --path names a folder of the repository itself, so nothing outside it is copied`);
    if (!existsSync(full)) return;
  }
}

export type CheckedFolder = { name: string; files: SkillFileEntry[]; allowedTools: string | null; dir: string };

/**
 * Checks the fetched folder `folder` of the checkout `root`: it holds a SKILL.md whose frontmatter
 * name is a valid skill name and which carries no tmb mark.
 */
function checkFolder(root: string, folder: string, hosts: readonly ProjectSkillHost[]): CheckedFolder {
  const dir = path.join(root, folder);
  const shownDir = folder === "" ? "the repository's root" : folder;
  refuseLinkedFolder(root, folder);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new ValueError(`the repository has no folder ${shownDir} at this commit`);
  const realRoot = realpathSync(root);
  const realDir = realpathSync(dir);
  if (realDir !== realRoot && !realDir.startsWith(`${realRoot}${path.sep}`)) throw new ValueError(`${shownDir} lies outside the repository, so nothing of it is copied`);
  const skillFile = path.join(dir, "SKILL.md");
  const shown = folder === "" ? "SKILL.md" : `${folder}/SKILL.md`;
  if (!existsSync(skillFile) || !lstatSync(skillFile).isFile()) throw new ValueError(`${shownDir} holds no SKILL.md, so it is no skill; name the skill's folder with --path`);
  const fields = frontmatterOf(readFileSync(skillFile, "utf8"), shown);
  const name = fields.name;
  if (typeof name !== "string" || !isSkillName(name)) {
    throw new ValueError(`${shown}'s name must be lowercase letters, digits and single hyphens, as a skill's folder is named, got ${JSON.stringify(name ?? null)}`);
  }
  if (hosts.some((host) => host.isTmbSkill(skillFile))) throw new ValueError(`${shown} carries tmb's mark, so it is one of tmb's own skills, which tmb installs itself`);
  return { name, files: filesOf(dir), allowedTools: allowedToolsOf(fields["allowed-tools"]), dir };
}

/** Runs `use` on a fresh temporary folder, which is removed afterwards whatever happens. */
function inTemporaryFolder<T>(use: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "tmb-published-skill-"));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Vets the skill in folder `folder` (the root when left out) of the git repository `url` at `ref`
 * (HEAD when left out). Reads only: records nothing, copies nothing, and removes what it fetched.
 * Refuses a failed fetch, a bad ref, and a folder with no SKILL.md, a bad name or tmb's mark.
 */
export function vetPublishedSkill(hosts: readonly ProjectSkillHost[], url: string, folder?: string, ref?: string): PublishedSkillVet {
  const source = urlOf(url);
  const inRepo = folderOf(folder);
  const wanted = ref === undefined || ref.trim() === "" ? "HEAD" : ref.trim();
  if (wanted.startsWith("-")) throw new ValueError(`a ref does not start with "-", got ${JSON.stringify(ref)}`);
  const shown = withoutCredentials(source);
  return inTemporaryFolder((dir) => {
    const commit = fetchCommit(dir, source, wanted);
    const checked = checkFolder(dir, inRepo, hosts);
    return { tier: "unlisted", name: checked.name, url: shown, path: inRepo, commit, files: checked.files, allowedTools: checked.allowedTools, draft: draftCommandOf({ url: shown, path: inRepo, commit }) };
  });
}

/**
 * Fetches the commit of `from`, checks its folder as the vet does and runs `use` on it while it is on
 * disk; what was fetched is removed afterwards. Refuses a commit that is no full sha or not in the repository.
 */
export function withPublishedSkill<T>(hosts: readonly ProjectSkillHost[], from: PublishedSkillSource, use: (skill: CheckedFolder, origin: SkillOrigin) => T): T {
  const url = urlOf(from.url);
  const folder = folderOf(from.path);
  const commit = commitOf(from.commit);
  return inTemporaryFolder((dir) => {
    const fetched = fetchCommit(dir, url, commit);
    if (fetched !== commit) throw new ValueError(`${withoutCredentials(url)} resolved ${commit} to ${fetched}; name the commit the vet printed`);
    return use(checkFolder(dir, folder, hosts), { url: withoutCredentials(url), path: folder, commit });
  });
}
