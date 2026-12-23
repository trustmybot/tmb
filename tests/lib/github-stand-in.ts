// A stand-in for GitHub: a fake `gh` on PATH backed by a JSON file, enough for tmb's mark on a
// reviewed commit and for the syncer's reads. It keeps the commit statuses tmb sets, but only on
// a commit the bare origin has (any other gets 422, as on GitHub), answers whether a branch's
// protection requires a status check, and opens a pull request, which the remote holds once a
// test asks it to. It also holds a remote's issues, pull requests, comments and milestones, and
// answers the REST reads the syncer makes: the lists with state, since, sort, direction and pages,
// single items, and ETag / If-None-Match → 304; and its batched GraphQL ask for who closed an
// item and what a pull request carries.
// A project is pointed at it by giving its origin a GitHub address that git rewrites to the bare
// repository, so pushes still go there.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Status = { state: string; context: string; description: string };
type Raw = Record<string, unknown>;
/** The remote's items in GitHub's own REST shapes. Issues and pull requests share one run of numbers. */
type Remote = { clock: number; nextNumber: number; nextCommentId: number; issues: Raw[]; pulls: Raw[]; comments: Raw[]; reviewComments: Raw[]; milestones: Raw[]; deleted: number[] };
type State = { statuses: Record<string, Status[]>; protection: Record<string, string[]>; origins: string[]; remote: Remote };

export const GITHUB_URL = "https://github.com/example/project.git";
/** What `gh pr create` prints unless the remote holds the pull requests it opens. */
export const PR_URL = "https://github.com/example/project/pull/1";
/** The remote repository the syncer names for a project pointed at the stand-in. */
export const REMOTE = "github.com/example/project";
/** The remote account that writes every item the stand-in holds. */
export const REMOTE_ACCOUNT = "octocat";
const API_ROOT = "https://api.github.com/repos/example/project";
const PAGE_ROOT = "https://github.com/example/project";

// The syncer's reads, part of the fake gh's program: `state`, `method`, `endpoint`, `include` and
// `headers` are set by the part before it. A path may be a full URL, as a next page's link is.
const REST_READS = String.raw`
const API = "https://api.github.com/";
const ROOT = "repos/example/project/";
const relative = endpoint === null ? "" : endpoint.startsWith(API) ? endpoint.slice(API.length) : endpoint;
if (method === "GET" && relative.startsWith(ROOT)) {
  const url = new URL(API + relative);
  const route = url.pathname.slice(("/" + ROOT).length);
  const query = url.searchParams;
  const remote = state.remote;
  const reasons = { 200: "OK", 304: "Not Modified", 404: "Not Found", 410: "Gone" };
  // As gh prints an answer: with --include the status line and headers first; non-zero for anything but 2xx.
  const answer = (status, body, extra = {}) => {
    const tag = status === 200 ? 'W/"' + require("node:crypto").createHash("sha1").update(body).digest("hex") + '"' : null;
    if (tag !== null && headers["if-none-match"] === tag) return answer(304, "", { ETag: tag });
    const sent = { "Content-Type": "application/json; charset=utf-8", ...(tag === null ? {} : { ETag: tag }), ...extra };
    if (include) process.stdout.write("HTTP/2.0 " + status + " " + reasons[status] + "\r\n" + Object.entries(sent).map(([name, value]) => name + ": " + value + "\r\n").join("") + "\r\n");
    process.stdout.write(body);
    if (status >= 300) { process.stderr.write("gh: " + reasons[status] + " (HTTP " + status + ")\n"); process.exit(1); }
    process.exit(0);
  };
  const notFound = () => answer(404, JSON.stringify({ message: "Not Found", documentation_url: "https://docs.github.com/rest" }));
  // The issues list holds the pull requests too, each marked with pull_request.
  const pullAsIssue = (pull) => ({
    url: API + ROOT + "issues/" + pull.number, html_url: pull.html_url, number: pull.number, node_id: pull.node_id, title: pull.title, body: pull.body,
    state: pull.state, user: pull.user, labels: pull.labels, assignees: pull.assignees, milestone: pull.milestone,
    created_at: pull.created_at, updated_at: pull.updated_at, pull_request: { url: pull.url, html_url: pull.html_url },
  });
  const list = (items, options) => {
    const wanted = query.get("state") ?? "open";
    const since = query.get("since");
    const key = query.get("sort") === "updated" ? "updated_at" : options.sortKey;
    const direction = query.get("direction") ?? options.direction;
    const chosen = items
      .filter((item) => !options.stated || wanted === "all" || item.state === wanted)
      .filter((item) => since === null || item.updated_at >= since)
      .sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (direction === "asc" ? 1 : -1));
    const perPage = Number(query.get("per_page") ?? 30);
    const page = Number(query.get("page") ?? 1);
    const extra = {};
    if (page * perPage < chosen.length) {
      const next = new URLSearchParams(query);
      next.set("page", String(page + 1));
      extra.Link = "<" + API + ROOT + route + "?" + next.toString() + '>; rel="next"';
    }
    answer(200, JSON.stringify(chosen.slice((page - 1) * perPage, page * perPage)), extra);
  };
  const one = (items, key, value) => {
    const found = items.find((item) => String(item[key]) === value);
    return found === undefined ? notFound() : answer(200, JSON.stringify(found));
  };
  let found;
  if (route === "issues") list([...remote.issues, ...remote.pulls.map(pullAsIssue)], { stated: true, sortKey: "created_at", direction: "desc" });
  else if (route === "issues/comments") list(remote.comments, { stated: false, sortKey: "created_at", direction: "asc" });
  else if (route === "pulls/comments") list(remote.reviewComments, { stated: false, sortKey: "created_at", direction: "asc" });
  else if (route === "pulls") list(remote.pulls, { stated: true, sortKey: "created_at", direction: "desc" });
  else if (route === "milestones") list(remote.milestones, { stated: true, sortKey: "number", direction: "asc" });
  else if ((found = /^issues\/comments\/(\d+)$/.exec(route))) one(remote.comments, "id", found[1]);
  else if ((found = /^pulls\/comments\/(\d+)$/.exec(route))) one(remote.reviewComments, "id", found[1]);
  else if ((found = /^pulls\/(\d+)$/.exec(route))) one(remote.pulls, "number", found[1]);
  else if ((found = /^milestones\/(\d+)$/.exec(route))) one(remote.milestones, "number", found[1]);
  else if ((found = /^issues\/(\d+)$/.exec(route))) {
    // GitHub answers 410 Gone for a deleted issue, and serves a pull request at its issue address too.
    if (remote.deleted.includes(Number(found[1]))) answer(410, JSON.stringify({ message: "This issue was deleted" }));
    one([...remote.issues, ...remote.pulls.map(pullAsIssue)], "number", found[1]);
  } else notFound();
}
`;

// The syncer's batched ask, part of the fake gh's program: a POST to graphql with the query on
// stdin, answered for the ids asked as GitHub's nodes(ids:) does. Every close and merge on this
// remote is by its one account; a pull request closes no issue and has no review or checks.
const GRAPHQL_READS = String.raw`
if (method === "POST" && endpoint === "graphql") {
  const asked = JSON.parse(readFileSync(0, "utf8"));
  const remote = state.remote;
  const closer = { nodes: [{ actor: { login: ${JSON.stringify(REMOTE_ACCOUNT)} } }] };
  const node = (id) => {
    const issue = remote.issues.find((one) => one.node_id === id);
    if (issue !== undefined) return { id, state: issue.state.toUpperCase(), timelineItems: issue.state === "closed" ? closer : { nodes: [] } };
    const pull = remote.pulls.find((one) => one.node_id === id);
    if (pull === undefined) return null;
    const pullState = pull.merged_at ? "MERGED" : pull.state.toUpperCase();
    return {
      id, state: pullState, mergedBy: pullState === "MERGED" ? { login: ${JSON.stringify(REMOTE_ACCOUNT)} } : null,
      timelineItems: pullState === "OPEN" ? { nodes: [] } : closer, closingIssuesReferences: { nodes: [] }, reviewDecision: null,
      commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
    };
  };
  // The ask for one pull request's failed checks names it by id, and no check fails on this remote.
  const data = typeof asked.variables?.id === "string" ? { node: { commits: { pageInfo: { hasPreviousPage: false }, nodes: [] } } } : { nodes: (asked.variables?.ids ?? []).map(node) };
  if (include) process.stdout.write("HTTP/2.0 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n\r\n");
  process.stdout.write(JSON.stringify({ data }));
  process.exit(0);
}
`;

// The fake gh's program: `gh api` reads and writes the state file, `gh pr` opens a pull request.
const PROGRAM = `
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const [statePath, downPath, offlinePath, holdPath, logPath, ...args] = process.argv.slice(2);
appendFileSync(logPath, args.join(" ") + "\\n");
const fail = (said) => { process.stderr.write(said + "\\n"); process.exit(1); };
if (args[0] === "pr" && args[1] === "create" && !existsSync(holdPath)) { console.log(${JSON.stringify(PR_URL)}); process.exit(0); }
if (args[0] === "pr" && args[1] === "create") {
  // The remote holds the pull request it opens, numbered on from its issues and pull requests.
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const option = (name) => { const at = args.indexOf(name); return at < 0 ? "" : args[at + 1]; };
  const remote = state.remote;
  remote.clock += 1;
  const at = new Date(Date.UTC(2026, 0, 1) + remote.clock * 1000).toISOString().replace(".000Z", "Z");
  const number = remote.nextNumber++;
  const repo = { full_name: "example/project" };
  const html_url = ${JSON.stringify(PAGE_ROOT)} + "/pull/" + number;
  remote.pulls.push({
    url: ${JSON.stringify(API_ROOT)} + "/pulls/" + number, html_url, number, node_id: "PR_" + number, title: option("--title"), body: option("--body"),
    state: "open", draft: false, merged_at: null, user: { login: ${JSON.stringify(REMOTE_ACCOUNT)} },
    head: { ref: option("--head"), sha: "0".repeat(40), repo }, base: { ref: option("--base"), sha: "1".repeat(40), repo },
    labels: [], assignees: [], milestone: null, created_at: at, updated_at: at,
  });
  writeFileSync(statePath, JSON.stringify(state));
  console.log(html_url);
  process.exit(0);
}
if (args[0] === "pr" && args[1] === "list") process.exit(0);
if (args[0] !== "api") fail("unknown command " + args.join(" "));
// What gh prints when it cannot reach github.com at all.
if (existsSync(offlinePath)) fail("error connecting to api.github.com\\ncheck your internet connection or https://githubstatus.com");
if (existsSync(downPath)) fail("HTTP 502: Bad Gateway");
let method = "GET", endpoint = null, include = false; const fields = {}, headers = {};
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--hostname") i++;
  else if (args[i] === "--include") include = true;
  else if (args[i] === "-H") { const header = args[++i]; const at = header.indexOf(":"); headers[header.slice(0, at).trim().toLowerCase()] = header.slice(at + 1).trim(); }
  else if (args[i] === "--method") method = args[++i];
  else if (args[i] === "-f") { const field = args[++i]; const at = field.indexOf("="); fields[field.slice(0, at)] = field.slice(at + 1); }
  else endpoint = args[i];
}
const state = JSON.parse(readFileSync(statePath, "utf8"));
const status = /^repos\\/example\\/project\\/statuses\\/([0-9a-f]{40})$/.exec(endpoint);
if (method === "POST" && status) {
  // GitHub keeps a status only on a commit it has: one pushed to origin.
  const has = state.origins.some((bare) => spawnSync("git", ["-C", bare, "cat-file", "-e", status[1] + "^{commit}"]).status === 0);
  if (!has) fail("HTTP 422: No commit found for SHA: " + status[1]);
  (state.statuses[status[1]] ??= []).push({ state: fields.state, context: fields.context, description: fields.description });
  writeFileSync(statePath, JSON.stringify(state));
  console.log(JSON.stringify({ state: fields.state, context: fields.context }));
  process.exit(0);
}
const rule = /^repos\\/example\\/project\\/branches\\/(.+)\\/protection\\/required_status_checks$/.exec(endpoint);
if (method === "GET" && rule) {
  const contexts = state.protection[decodeURIComponent(rule[1])];
  if (contexts === undefined) fail("gh: Branch not protected (HTTP 404: Not Found)");
  console.log(JSON.stringify({ strict: false, contexts }));
  process.exit(0);
}
` +
  REST_READS +
  GRAPHQL_READS +
  `
fail("HTTP 404: Not Found (" + method + " " + endpoint + ")");
`;

/** Gives a bare origin a GitHub address while keeping git traffic local. */
export function pointGithubOrigin(project: string, git: (cwd: string, ...args: string[]) => string): string {
  const bare = git(project, "config", "--get", "remote.origin.url");
  git(project, "config", `url.${bare}.insteadOf`, GITHUB_URL);
  git(project, "config", "remote.origin.url", GITHUB_URL);
  return bare;
}

/** Puts the stand-in's `gh` first on `env.PATH`; returns what a test reads and sets on it. */
export function githubStandIn(scratch: string, env: Record<string, string>, git: (cwd: string, ...args: string[]) => string) {
  const folder = path.join(scratch, "github-stand-in");
  const bin = path.join(folder, "bin");
  mkdirSync(bin, { recursive: true });
  const statePath = path.join(folder, "state.json");
  const downPath = path.join(folder, "down");
  const offlinePath = path.join(folder, "offline");
  const holdPath = path.join(folder, "hold-pull-requests");
  const logPath = path.join(folder, "gh.log");
  const programPath = path.join(folder, "gh.cjs");
  const remote: Remote = { clock: 0, nextNumber: 1, nextCommentId: 1, issues: [], pulls: [], comments: [], reviewComments: [], milestones: [], deleted: [] };
  writeFileSync(statePath, JSON.stringify({ statuses: {}, protection: {}, origins: [], remote } satisfies State));
  writeFileSync(logPath, "");
  writeFileSync(programPath, PROGRAM);
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nexec '${process.execPath}' '${programPath}' '${statePath}' '${downPath}' '${offlinePath}' '${holdPath}' '${logPath}' "$@"\n`, { mode: 0o755 });
  env.PATH = `${bin}${path.delimiter}${env.PATH}`;

  const read = (): State => JSON.parse(readFileSync(statePath, "utf8")) as State;
  /** Changes the remote's items and moves its clock one second on; `change` gets the time it gives the change. */
  const onRemote = <T>(change: (remote: Remote, at: string) => T): T => {
    const state = read();
    state.remote.clock += 1;
    const at = new Date(Date.UTC(2026, 0, 1) + state.remote.clock * 1000).toISOString().replace(".000Z", "Z");
    const result = change(state.remote, at);
    writeFileSync(statePath, JSON.stringify(state));
    return result;
  };
  const user = { login: REMOTE_ACCOUNT };
  const findIssue = (remote: Remote, number: number): Raw => {
    const issue = remote.issues.find((one) => one.number === number);
    if (issue === undefined) throw new Error(`the stand-in has no issue ${number}`);
    return issue;
  };
  return {
    /** The statuses set on `sha`, oldest first. */
    statuses(sha: string): Status[] {
      return read().statuses[sha] ?? [];
    },
    /** Sets the status checks `branch`'s protection requires; null for no such rule. */
    protect(branch: string, contexts: string[] | null): void {
      const state = read();
      if (contexts === null) delete state.protection[branch];
      else state.protection[branch] = contexts;
      writeFileSync(statePath, JSON.stringify(state));
    },
    /** Takes GitHub out of reach (every `gh api` call fails) or brings it back. */
    down(isDown: boolean): void {
      if (isDown) writeFileSync(downPath, "");
      else if (existsSync(downPath)) rmSync(downPath);
    },
    /** Takes github.com out of reach as a lost network does: gh cannot connect at all. Or brings it back. */
    offline(isOffline: boolean): void {
      if (isOffline) writeFileSync(offlinePath, "");
      else if (existsSync(offlinePath)) rmSync(offlinePath);
    },
    /**
     * Has the remote hold each pull request `gh pr create` opens from now on, numbered on from its
     * issues and pull requests, so the syncer reads it; or goes back to printing PR_URL and holding none.
     */
    holdPullRequests(hold: boolean): void {
      if (hold) writeFileSync(holdPath, "");
      else if (existsSync(holdPath)) rmSync(holdPath);
    },
    log(): string {
      return readFileSync(logPath, "utf8");
    },
    /** Opens an issue on the remote; returns its number. */
    openIssue(title: string, body = ""): number {
      return onRemote((remote, at) => {
        const number = remote.nextNumber++;
        remote.issues.push({
          url: `${API_ROOT}/issues/${number}`,
          html_url: `${PAGE_ROOT}/issues/${number}`,
          number,
          node_id: `I_${number}`,
          title,
          body,
          state: "open",
          state_reason: null,
          user,
          labels: [],
          assignees: [],
          milestone: null,
          created_at: at,
          updated_at: at,
          closed_at: null,
        });
        return number;
      });
    },
    /** Closes an issue on the remote, as completed. */
    closeIssue(number: number): void {
      onRemote((remote, at) => Object.assign(findIssue(remote, number), { state: "closed", state_reason: "completed", closed_at: at, updated_at: at }));
    },
    /** Deletes an issue on the remote: no list holds it, and asking for it answers 410 Gone. */
    deleteIssue(number: number): void {
      onRemote((remote) => {
        const deleted = findIssue(remote, number);
        remote.issues = remote.issues.filter((issue) => issue !== deleted);
        remote.comments = remote.comments.filter((comment) => comment.issue_url !== `${API_ROOT}/issues/${number}`);
        remote.deleted.push(number);
      });
    },
    /** Writes a comment on an issue, which changes the issue too, as on GitHub; returns the comment's id. */
    comment(number: number, body: string): number {
      return onRemote((remote, at) => {
        findIssue(remote, number).updated_at = at;
        const id = remote.nextCommentId++;
        remote.comments.push({
          url: `${API_ROOT}/issues/comments/${id}`,
          html_url: `${PAGE_ROOT}/issues/${number}#issuecomment-${id}`,
          issue_url: `${API_ROOT}/issues/${number}`,
          id,
          node_id: `IC_${id}`,
          body,
          user,
          created_at: at,
          updated_at: at,
        });
        return id;
      });
    },
    /** Opens a pull request on the remote, from a branch of the same repository; returns its number. */
    openPullRequest(title: string, head: string): number {
      return onRemote((remote, at) => {
        const number = remote.nextNumber++;
        const repo = { full_name: "example/project" };
        remote.pulls.push({
          url: `${API_ROOT}/pulls/${number}`,
          html_url: `${PAGE_ROOT}/pull/${number}`,
          number,
          node_id: `PR_${number}`,
          title,
          body: "",
          state: "open",
          draft: false,
          merged_at: null,
          user,
          head: { ref: head, sha: "0".repeat(40), repo },
          base: { ref: "main", sha: "1".repeat(40), repo },
          labels: [],
          assignees: [],
          milestone: null,
          created_at: at,
          updated_at: at,
        });
        return number;
      });
    },
    /** Merges a pull request on the remote, as its merge button does. */
    mergePullRequest(number: number): void {
      onRemote((remote, at) => {
        const pull = remote.pulls.find((one) => one.number === number);
        if (pull === undefined) throw new Error(`the stand-in has no pull request ${number}`);
        Object.assign(pull, { state: "closed", merged_at: at, closed_at: at, updated_at: at });
      });
    },
    /** Gives the project's origin the stand-in's GitHub address; git still pushes to and fetches from the bare repository. */
    point(project: string): void {
      const bare = pointGithubOrigin(project, git);
      const state = read();
      state.origins.push(bare);
      writeFileSync(statePath, JSON.stringify(state));
    },
  };
}
