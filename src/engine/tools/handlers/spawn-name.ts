import { type Actor, PLANNER_ROLE, type Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";

export type SpawnNameKind = "task" | "feature";
export type SpawnNamer = (title: string, suffix?: string) => string;
export type SpawnCandidate = { kind: SpawnNameKind; id: string; title: string };
export type NamedSpawn = SpawnCandidate & { name: string };

export const SPAWN_ALIAS_FIELD = {
  type: "string",
  pattern: "^[A-Za-z][A-Za-z0-9 _-]{0,47}$",
  description: "For the planner when the brief has no readable spawnName. A short ASCII title for the host display only, such as Fix login.",
} as const;

const ATTEMPT = "__attempt_";

function spawnTitles(store: Store, namer: SpawnNamer) {
  const owners = new Map<string, string>();
  const latest = new Map<string, NamedSpawn>();
  const versions = new Map<string, Map<string, string>>();
  const issueIds = new Map<string, string>();
  const titles = new Map<string, string>();
  const supplied = new Map<string, string>();
  for (const { recordId: id, recordKind, data } of store.workTitleEvents()) {
    const kind = recordKind === "task" ? "task" : "feature";
    const updatedTitle = kind === "task" ? data.title : data.name;
    if (typeof updatedTitle === "string") titles.set(id, updatedTitle);
    if (typeof data.spawn_alias === "string") supplied.set(id, data.spawn_alias);
    const title = titles.get(id);
    latest.delete(id);
    if (title === undefined) continue;
    if (typeof data.issue_id === "string") issueIds.set(id, data.issue_id);
    const issueId = issueIds.get(id);
    const issueTitle = issueId === undefined || namer(title) !== "" ? undefined : store.history(issueId)[0]?.data.title;
    const readable = [title, issueTitle, supplied.get(id)].find((value): value is string => typeof value === "string" && namer(value) !== "");
    if (readable === undefined) continue;
    const base = namer(readable);
    let aliases = versions.get(id);
    if (aliases === undefined) versions.set(id, aliases = new Map());
    let name = aliases.get(base);
    if (name === undefined) {
      name = base;
      for (let collision = 2; owners.has(name); collision++) name = namer(readable, `_${collision}`);
      owners.set(name, id);
      aliases.set(base, name);
    }
    latest.set(id, { kind, id, title, name });
  }
  return latest;
}

function runsOnSpawn(store: Store, { kind, id }: SpawnCandidate) {
  return kind === "task" ? store.listTaskRuns(id) : store.listFeatureRuns(id);
}

export function nextSpawnName(store: Store, candidate: NamedSpawn): string {
  const { name } = candidate;
  let attempt = 1;
  for (const run of runsOnSpawn(store, candidate)) {
    const earlier = store.runs.spawnName(run.id);
    if (earlier === name) attempt = Math.max(attempt, 2);
    else if (earlier?.startsWith(name + ATTEMPT)) attempt = Math.max(attempt, Number(earlier.slice(name.length + ATTEMPT.length)) + 1);
  }
  return attempt === 1 ? name : `${name}${ATTEMPT}${attempt}`;
}

export function nameSpawn(store: Store, namer: SpawnNamer, candidate: SpawnCandidate): string | undefined {
  const named = spawnTitles(store, namer).get(candidate.id);
  return named === undefined ? undefined : nextSpawnName(store, named);
}

export function currentSpawn(store: Store, namer: SpawnNamer, kind: SpawnNameKind, name: string): (NamedSpawn & { baseName: string }) | null {
  const base = name.split(ATTEMPT, 1)[0];
  for (const candidate of spawnTitles(store, namer).values()) {
    if (candidate.kind === kind && candidate.name === base && nextSpawnName(store, candidate) === name) return { ...candidate, baseName: candidate.name, name };
  }
  return null;
}

export function spawnNameHelp(kind: SpawnNameKind): string {
  const tool = kind === "task" ? "task_brief" : "feature_brief";
  return `Call ${tool} with spawn_alias set to a short ASCII title for this work, such as "Fix login". Copy the resulting spawnName into task_name.`;
}

export function saveSpawnAlias(store: Store, actor: Actor, namer: SpawnNamer | undefined, candidate: SpawnCandidate, alias: string): void {
  if (actor.kind !== "agent" || actor.role !== PLANNER_ROLE) throw new HandlerError("refused", "only the planner can supply spawn_alias");
  if (namer === undefined || namer(alias) === "") throw new HandlerError("invalid_input", "spawn_alias needs a host that names launches and a readable ASCII title");
  const { kind, id } = candidate;
  store.transaction(() => {
    const events = store.history(id);
    const earlier = events.findLast(({ data }) => typeof data.spawn_alias === "string")?.data.spawn_alias;
    if (earlier !== alias) store.setSpawnAlias(actor, kind, id, alias);
  });
}
