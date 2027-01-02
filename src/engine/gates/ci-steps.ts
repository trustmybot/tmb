// The commands a repo's CI runs on a pull request, as its files name them: GitHub's workflows and GitLab's file.
// It reads YAML and runs nothing. What it cannot read it names, so that nobody takes the list for the whole.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { isObject } from "../platform/index.ts";

/** One command line of a step: the file that names it, the folder it runs in from the repo's top, "" for the top, and its text. */
export type CiStep = { file: string; dir: string; text: string };
export type CiSteps = { steps: CiStep[]; unread: string[] };

const GITHUB_FOLDER = ".github/workflows";
const GITLAB = ".gitlab-ci.yml";
/** The files of the CI systems tmb does not read. */
const OTHER_CI = [".circleci/config.yml", ".travis.yml", "azure-pipelines.yml", "Jenkinsfile", "bitbucket-pipelines.yml", ".buildkite/pipeline.yml", ".drone.yml", ".woodpecker.yml", "appveyor.yml", ".appveyor.yml", ".cirrus.yml"];

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]);
const part = (value: unknown, key: string): Record<string, unknown> => {
  const found = isObject(value) ? value[key] : undefined;
  return isObject(found) ? found : {};
};

/** `to` from the folder `from`, both from the repo's top; null when it is no fixed folder of the repo. */
function folderIn(from: string, to: string): string | null {
  if (/[$~]/.test(to) || path.posix.isAbsolute(to)) return null;
  const folder = path.posix.join(from, to.replace(/^(['"])(.*)\1$/, "$2")).replace(/\/+$/, "");
  return folder === ".." || folder.startsWith("../") ? null : folder === "." ? "" : folder;
}

const MOVES = /\b(?:cd|pushd|popd)\b/;

/** The commands of one line joined with `&&`, and the folder the line ends in; a `cd` moves those after it. Null as the folder when it is not known. */
function lineSteps(file: string, line: string, start: string): { steps: CiStep[]; dir: string | null } {
  let dir: string | null = start;
  const steps: CiStep[] = [];
  for (const text of line.split("&&").map((each) => each.trim())) {
    if (dir === null) break;
    if (MOVES.test(text)) {
      const to = /^cd\s+(\S+)$/.exec(text)?.[1];
      dir = to === undefined ? null : folderIn(dir, to);
    }
    else steps.push({ file, dir, text });
  }
  return { steps, dir };
}

/** Pull request events that bring new code to check. */
const CODE_EVENTS = ["opened", "synchronize", "reopened", "ready_for_review"];

function runsOnPullRequest(on: unknown): boolean {
  if (!isObject(on)) return listOf(on).includes("pull_request");
  if (!Object.hasOwn(on, "pull_request")) return false;
  const types = listOf(part(on, "pull_request").types);
  return types.length === 0 || types.some((type) => CODE_EVENTS.includes(String(type)));
}

/** One condition that a pull request can meet. */
const MET_ON_PULL_REQUEST = /^(?:true|success\(\)|always\(\)|!\s*cancelled\(\)|github\.event_name\s*==\s*'pull_request'|github\.event_name\s*!=\s*'(?!pull_request')\w+'|(?:matrix|needs|steps|runner)\.[^()]*)$/;

/** Whether an `if` of a job or a step can hold on a pull request. One it does not know counts as no. */
function holdsOnPullRequest(condition: unknown): boolean {
  if (condition === undefined) return true;
  const text = String(condition).trim().replace(/^\$\{\{(.*)\}\}$/s, "$1");
  return text.split("||").some((either) => either.split("&&").every((each) => MET_ON_PULL_REQUEST.test(each.trim())));
}

function workflowSteps(file: string, workflow: Record<string, unknown>): CiSteps {
  const found: CiSteps = { steps: [], unread: [] };
  if (!runsOnPullRequest(workflow.on)) return found;
  for (const [name, job] of Object.entries(part(workflow, "jobs"))) {
    // A job with services needs their containers.
    if (!isObject(job) || !holdsOnPullRequest(job.if) || job.services !== undefined) continue;
    if (typeof job.uses === "string") found.unread.push(`${file}: its job ${name} calls ${job.uses}`);
    const defaults = { ...part(part(workflow, "defaults"), "run"), ...part(part(job, "defaults"), "run") };
    for (const step of listOf(job.steps)) {
      if (!isObject(step) || typeof step.run !== "string" || !holdsOnPullRequest(step.if)) continue;
      const shell = step.shell ?? defaults.shell;
      if (shell !== undefined && !/^(?:bash|sh)\b/.test(String(shell))) continue;
      // A value the workflow fills in, such as a secret, is not there when the command runs outside it.
      if (Object.values(part(step, "env")).some((value) => String(value).includes("${{"))) continue;
      const dir = folderIn("", String(step["working-directory"] ?? defaults["working-directory"] ?? "."));
      const line = step.run.trim();
      if (dir !== null && !line.includes("\n")) found.steps.push(...lineSteps(file, line, dir).steps);
    }
  }
  return found;
}

/** GitLab's top keys that are no job. */
const GITLAB_KEYS = new Set(["after_script", "before_script", "cache", "default", "image", "include", "services", "spec", "stages", "variables", "workflow"]);
const NOT_AUTOMATIC = new Set(["manual", "never", "on_failure"]);

/** A GitLab job with what it extends below its own keys. */
function extended(config: Record<string, unknown>, name: string, seen: readonly string[] = []): Record<string, unknown> {
  const job = config[name];
  if (!isObject(job) || seen.includes(name)) return {};
  return Object.assign({}, ...listOf(job.extends).map((parent) => extended(config, String(parent), [...seen, name])), job);
}

/** Whether a GitLab job runs on a merge request, or on each push to its branch. */
function runsOnMergeRequest(job: Record<string, unknown>): boolean {
  if (NOT_AUTOMATIC.has(String(job.when))) return false;
  if (job.rules !== undefined) {
    const isMergeRequest = (condition: unknown) => condition === undefined || (/merge_request_event|CI_MERGE_REQUEST_/.test(String(condition)) && !/!=|!~/.test(String(condition)));
    const rule = listOf(job.rules).filter(isObject).find((each) => isMergeRequest(each.if));
    return rule !== undefined && !NOT_AUTOMATIC.has(String(rule.when));
  }
  const refs = (value: unknown) => listOf(isObject(value) ? value.refs : value);
  const only = refs(job.only);
  return !refs(job.except).some((ref) => ref === "merge_requests" || ref === "branches") && (only.length === 0 || only.includes("merge_requests") || only.includes("branches"));
}

function gitlabSteps(config: Record<string, unknown>): CiSteps {
  const found: CiSteps = { steps: [], unread: config.include === undefined ? [] : [`${GITLAB}: the files it includes`] };
  const defaults = part(config, "default");
  for (const name of Object.keys(config)) {
    if (GITLAB_KEYS.has(name) || name.startsWith(".")) continue;
    const job = extended(config, name);
    if (!runsOnMergeRequest(job) || (job.services ?? defaults.services ?? config.services) !== undefined) continue;
    let dir: string | null = "";
    for (const line of [...listOf(job.before_script ?? defaults.before_script ?? config.before_script), ...listOf(job.script)].flat()) {
      if (dir === null) break;
      if (typeof line !== "string") continue;
      if (line.trim().includes("\n")) {
        // Commands of several lines are not taken, but one that moves leaves the folder unknown.
        if (MOVES.test(line)) dir = null;
        continue;
      }
      const read = lineSteps(GITLAB, line, dir);
      found.steps.push(...read.steps);
      dir = read.dir;
    }
  }
  return found;
}

/** The steps of one file, or the file named as not read. */
function stepsOfFile(repoDir: string, file: string, read: (config: Record<string, unknown>) => CiSteps): CiSteps {
  try {
    const config: unknown = Bun.YAML.parse(readFileSync(path.join(repoDir, file), "utf8"));
    if (isObject(config)) return read(config);
  } catch {
    // Named below: a file that does not parse, or cannot be opened.
  }
  return { steps: [], unread: [`${file}: it does not parse`] };
}

/** Every command line the repo's CI runs on a pull request, and what of its CI was not read. */
export function ciSteps(repoDir: string): CiSteps {
  const folder = path.join(repoDir, GITHUB_FOLDER);
  const workflows = existsSync(folder) ? readdirSync(folder).filter((name) => /\.ya?ml$/.test(name)).sort() : [];
  const read = workflows.map((name) => stepsOfFile(repoDir, `${GITHUB_FOLDER}/${name}`, (config) => workflowSteps(`${GITHUB_FOLDER}/${name}`, config)));
  if (existsSync(path.join(repoDir, GITLAB))) read.push(stepsOfFile(repoDir, GITLAB, gitlabSteps));
  return {
    steps: read.flatMap(({ steps }) => steps),
    unread: [...read.flatMap(({ unread }) => unread), ...OTHER_CI.filter((file) => existsSync(path.join(repoDir, file))).map((file) => `${file}: tmb reads GitHub's and GitLab's CI only`)],
  };
}
