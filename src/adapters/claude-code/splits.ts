// The split of usage the record holds as totals only, found again in Claude Code's transcripts: a run's
// in its session's <session id>/subagents/agent-<agent id>.jsonl, a session's own in <session id>.jsonl.
// The totals are the evidence: four token counts per model do not agree by chance.
import path from "node:path";
import { hasTokens, type ModelUsage, type EndedUsage } from "../../engine/index.ts";
import { entriesIn, type HostEnv } from "../common/index.ts";
import { projectsFolder, sessionKey } from "./activity.ts";
import { type ModelRequest, requestsOfTranscriptFile, usageOf } from "./usage.ts";

/** How far outside its run's start and end a transcript's usage may lie: the hooks that wrote those ran a little later or earlier. */
const SLACK_MS = 2 * 60_000;

type Transcript = { of: EndedUsage["of"]; session: string; file: string };

/** The transcripts the waiting usage may be in: only those of the sessions it names, unless some run names none. */
function transcriptsFor(waiting: readonly EndedUsage[], projects: string): Transcript[] {
  const runs = waiting.filter((usage) => usage.of === "run");
  const everyRun = runs.some((usage) => usage.hostSessionId === null);
  const keysOf = (usages: readonly EndedUsage[]) => new Set(usages.flatMap(({ hostSessionId }) => (hostSessionId === null ? [] : [sessionKey(hostSessionId)])));
  const runSessions = keysOf(runs);
  const sessions = keysOf(waiting.filter((usage) => usage.of === "session"));
  return entriesIn(projects).flatMap(({ name: project }) =>
    entriesIn(path.join(projects, project)).flatMap(({ name }): Transcript[] => {
      const entry = path.join(projects, project, name);
      if (name.endsWith(".jsonl")) {
        const session = sessionKey(path.parse(name).name);
        return sessions.has(session) ? [{ of: "session", session, file: entry }] : [];
      }
      const session = sessionKey(name);
      if (!everyRun && !runSessions.has(session)) return [];
      const subagents = path.join(entry, "subagents");
      return entriesIn(subagents)
        .filter((file) => file.name.startsWith("agent-") && file.name.endsWith(".jsonl"))
        .map((file) => ({ of: "run", session, file: path.join(subagents, file.name) }));
    }),
  );
}

/** A usage's totals per model that used a token, as one text to compare by. */
function totalsKey(usage: readonly ModelUsage[]): string {
  const totals = usage.filter(hasTokens).map((each) => [each.model, each.inputTokens, each.outputTokens, each.cacheReadTokens, each.cacheWriteTokens]);
  return JSON.stringify(totals.sort(([a], [b]) => (a! < b! ? -1 : 1)));
}

/** A usage's parts per model, as one text to compare by. */
const splitKey = (usage: readonly ModelUsage[]): string => JSON.stringify(usage.map(({ model, parts }) => [model, parts]));

/** Whether all of a transcript's usage lies in the time of the run or session. */
function within(usage: readonly ModelUsage[], { startedAt, endedAt }: EndedUsage): boolean {
  const from = Date.parse(startedAt) - SLACK_MS;
  const to = Date.parse(endedAt) + SLACK_MS;
  return usage.every(({ firstUsedAt, lastUsedAt }) => firstUsedAt !== undefined && lastUsedAt !== undefined && Date.parse(firstUsedAt) >= from && Date.parse(lastUsedAt) <= to);
}

/** The requests a run made between its start and its end. */
function stretchOf(requests: readonly ModelRequest[], { startedAt, endedAt }: EndedUsage): ModelRequest[] {
  const [from, to] = [Date.parse(startedAt), Date.parse(endedAt)];
  return requests.filter(({ request: { firstUsedAt } }) => firstUsedAt !== null && Date.parse(firstUsedAt) >= from && Date.parse(firstUsedAt) <= to);
}

/** The runs whose stretches of one transcript share a request with another run's. */
function overlapping(stretches: ReadonlyMap<string, readonly ModelRequest[]>): Set<string> {
  const runsOf = new Map<string, string[]>();
  for (const [run, requests] of stretches) for (const { id } of requests) runsOf.set(id, [...(runsOf.get(id) ?? []), run]);
  return new Set([...runsOf.values()].filter((runs) => runs.length > 1).flat());
}

/** What one transcript, or its copies, gives the runs and sessions that fit it. */
type Fit = { usage: ModelUsage[]; files: number; ids: Set<string> };

/** Each id with the one usage that fits it; an id two different ones fit is left out. */
function onlyFits(fits: readonly (readonly [string, ModelUsage[]])[]): Map<string, ModelUsage[]> {
  const byId = Map.groupBy(fits, ([id]) => id);
  return new Map([...byId].flatMap(([id, held]) => (new Set(held.map(([, usage]) => splitKey(usage))).size === 1 ? [[id, held[0]![1]] as const] : [])));
}

/**
 * The split usage of each waiting run and session that exactly one split fits, by id. A whole transcript
 * goes first: those with one split are copies of each other, and each serves one run, so when more fit than
 * there are copies, nothing says whose it is and none gets it. A run no whole transcript fits may fit the
 * requests between its start and end in a transcript no run fits whole, as a resumed agent's; runs that
 * would share a request get none. `split` holds the usage split already, which keeps the transcript or
 * stretch it fits. A file that cannot be read is skipped.
 */
export function splitsOf(waiting: readonly EndedUsage[], split: readonly EndedUsage[], env: HostEnv = process.env): Map<string, ModelUsage[]> {
  const waits = new Set(waiting.map(({ id }) => id));
  const measured = [...waiting, ...split].map((usage) => ({ ...usage, totals: totalsKey(usage.cost) }));
  const inSession = Map.groupBy(measured, ({ of, hostSessionId }) => of + (hostSessionId === null ? "" : sessionKey(hostSessionId)));
  const whole = new Map<string, Fit>();
  const stretches: Map<string, ModelRequest[]>[] = [];
  for (const { of, session, file } of transcriptsFor(waiting, projectsFolder(env))) {
    const requests = requestsOfTranscriptFile(file);
    const usage = (usageOf(requests) ?? []).filter(hasTokens);
    if (usage.length === 0 || usage.some((each) => each.parts === undefined)) continue;
    const here = [...(inSession.get(of + session) ?? []), ...(inSession.get(of) ?? [])];
    const totals = totalsKey(usage);
    const fitting = here.filter((each) => each.totals === totals && within(usage, each));
    if (fitting.length > 0) {
      const key = splitKey(usage);
      const fit = whole.get(key) ?? { usage, files: 0, ids: new Set() };
      fit.files += 1;
      for (const { id } of fitting) fit.ids.add(id);
      whole.set(key, fit);
    } else if (of === "run") {
      const found = here.map((run) => [run, stretchOf(requests, run)] as const).filter(([run, stretch]) => stretch.length > 0 && totalsKey(usageOf(stretch)!) === run.totals);
      if (found.length > 0) stretches.push(new Map(found.map(([{ id }, stretch]) => [id, stretch])));
    }
  }
  const fits = [...whole.values()];
  const fitWhole = new Set(fits.flatMap(({ ids }) => [...ids]));
  const shared = new Set(fits.filter(({ files, ids }) => ids.size > files).flatMap(({ ids }) => [...ids]));
  const wholes = onlyFits(fits.flatMap(({ usage, ids }) => [...ids].map((id) => [id, usage] as const)));
  const parts = stretches.map((byRun) => new Map([...byRun].filter(([id]) => !fitWhole.has(id))));
  for (const byRun of parts) for (const id of overlapping(byRun)) shared.add(id);
  const partly = onlyFits(parts.flatMap((byRun) => [...byRun].map(([id, stretch]) => [id, usageOf(stretch)!.filter(hasTokens)] as const)));
  return new Map([...wholes, ...partly].filter(([id]) => waits.has(id) && !shared.has(id)));
}
