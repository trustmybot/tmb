import type { Store } from "../../record/index.ts";

export type SpawnNameKind = "task" | "feature";
export type SpawnNamer = (kind: SpawnNameKind, title: string, number: number) => string;
export type SpawnCandidate = { kind: SpawnNameKind; id: string; title: string };

export function nameSpawn(store: Store, name: SpawnNamer, { kind, id, title }: SpawnCandidate): string {
  const number = store.createdRecordIds(kind).indexOf(id) + 1;
  if (number === 0) throw new Error("Cannot name a start whose creation is absent from the record.");
  return name(kind, title, number);
}

export function spawnRecord(
  store: Store, namer: SpawnNamer, kind: SpawnNameKind, number: number, name: string, historical: boolean,
): SpawnCandidate | null {
  const id = store.createdRecordIds(kind)[number - 1];
  if (id === undefined) return null;
  const title = kind === "task" ? store.getTask(id)?.title : store.getFeature(id)?.name;
  if (title === undefined) return null;
  if (namer(kind, title, number) === name) return { kind, id, title };
  if (historical && kind === "task" && store.history(id).some(({ data }) => typeof data.title === "string" && namer(kind, data.title, number) === name)) {
    return { kind, id, title };
  }
  return null;
}
