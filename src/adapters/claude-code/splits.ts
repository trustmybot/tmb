// The split of usage the record holds as totals only, found again in Claude Code's transcripts: a run's
// in its session's <session id>/subagents/agent-<agent id>.jsonl, a session's own in <session id>.jsonl.
// The totals are the evidence: four token counts per model do not agree by chance.
import path from "node:path";
import { hasTokens, type ModelUsage, type UnsplitUsage } from "../../engine/index.ts";
import { entriesIn, type HostEnv } from "../common/index.ts";
import { projectsFolder, sessionKey } from "./activity.ts";
import { usageOfTranscriptFile } from "./usage.ts";

/** How far outside its run's start and end a transcript's usage may lie: the hooks that wrote those ran a little later or earlier. */
const SLACK_MS = 2 * 60_000;

type Transcript = { of: UnsplitUsage["of"]; session: string; file: string };

/** The transcripts the waiting usage may be in: only those of the sessions it names, unless some run names none. */
function transcriptsFor(waiting: readonly UnsplitUsage[], projects: string): Transcript[] {
  const runs = waiting.filter((usage) => usage.of === "run");
  const everyRun = runs.some((usage) => usage.hostSessionId === null);
  const keysOf = (usages: readonly UnsplitUsage[]) => new Set(usages.flatMap(({ hostSessionId }) => (hostSessionId === null ? [] : [sessionKey(hostSessionId)])));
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

/** Whether all of a transcript's usage lies in the time of the run or session. */
function within(usage: readonly ModelUsage[], { startedAt, endedAt }: UnsplitUsage): boolean {
  const from = Date.parse(startedAt) - SLACK_MS;
  const to = Date.parse(endedAt) + SLACK_MS;
  return usage.every(({ firstUsedAt, lastUsedAt }) => firstUsedAt !== undefined && lastUsedAt !== undefined && Date.parse(firstUsedAt) >= from && Date.parse(lastUsedAt) <= to);
}

/**
 * The split usage of each waiting run and session that exactly one split fits, by id. Transcripts with
 * one split are copies of each other, and each serves one run: when more runs fit than there are
 * copies, nothing says whose it is, and none gets it. A file that cannot be read is skipped.
 */
export function splitsOf(waiting: readonly UnsplitUsage[], env: HostEnv = process.env): Map<string, ModelUsage[]> {
  const byTotals = Map.groupBy(waiting, ({ of, cost }) => of + totalsKey(cost));
  const splits = new Map<string, { usage: ModelUsage[]; files: number; fits: Set<string> }>();
  for (const { of, session, file } of transcriptsFor(waiting, projectsFolder(env))) {
    const usage = (usageOfTranscriptFile(file) ?? []).filter(hasTokens);
    if (usage.length === 0 || usage.some((each) => each.parts === undefined)) continue;
    const fitting = (byTotals.get(of + totalsKey(usage)) ?? []).filter((each) => (each.hostSessionId === null || sessionKey(each.hostSessionId) === session) && within(usage, each));
    if (fitting.length === 0) continue;
    const key = JSON.stringify(usage.map(({ model, parts }) => [model, parts]));
    const split = splits.get(key) ?? { usage, files: 0, fits: new Set() };
    split.files += 1;
    for (const { id } of fitting) split.fits.add(id);
    splits.set(key, split);
  }
  const fitted = [...splits.values()].flatMap(({ fits }) => [...fits]);
  const ambiguous = new Set(fitted.filter((id, i) => fitted.indexOf(id) !== i));
  return new Map([...splits.values()].filter(({ files, fits }) => fits.size <= files).flatMap(({ usage, fits }) => [...fits].filter((id) => !ambiguous.has(id)).map((id): [string, ModelUsage[]] => [id, usage])));
}
