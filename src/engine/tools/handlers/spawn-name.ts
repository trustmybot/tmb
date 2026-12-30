import type { Store } from "../../record/index.ts";

export type SpawnNameKind = "task" | "feature";
export type SpawnNamer = (title: string, suffix?: string) => string;
export type SpawnCandidate = { kind: SpawnNameKind; id: string; title: string };
export type NamedSpawn = SpawnCandidate & { name: string };

const ATTEMPT = "__attempt_";

function spawnTitles(store: Store, namer: SpawnNamer) {
  const owners = new Map<string, string>();
  const latest = new Map<string, NamedSpawn>();
  const versions = new Map<string, Map<string, string>>();
  const issueIds = new Map<string, string>();
  for (const { recordId: id, recordKind, data } of store.workTitleEvents()) {
    const kind = recordKind === "task" ? "task" : "feature";
    const title = kind === "task" ? data.title : data.name;
    latest.delete(id);
    if (typeof title !== "string") continue;
    if (typeof data.issue_id === "string") issueIds.set(id, data.issue_id);
    const issueId = issueIds.get(id);
    const issueTitle = issueId === undefined || namer(title) !== "" ? undefined : store.history(issueId)[0]?.data.title;
    const readable = typeof issueTitle === "string" ? issueTitle : title;
    const base = namer(readable);
    if (base === "") continue;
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
