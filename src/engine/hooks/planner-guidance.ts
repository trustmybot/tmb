import { createHash } from "node:crypto";
import { namingProgram } from "../platform/index.ts";
import type { Store } from "../record/index.ts";
import { joined, textSize, type TextUnit } from "../session/index.ts";
import { isReviewerHost, plannerReviewRoutes, PLANNER_FILE, withRules } from "../team/index.ts";

export const plannerRole = withRules(PLANNER_FILE.body, PLANNER_FILE.name);

export const HOST_NOTE_HEADING = "## On this host";

export type PlannerGuidanceOptions = { opening?: string; hostNote?: string };

export function hostNoteSection(hostNote: string | undefined): string {
  return hostNote === undefined || hostNote.trim() === "" ? "" : `${HOST_NOTE_HEADING}\n\n${hostNote.trim()}`;
}

function guidanceOf({ opening, hostNote }: PlannerGuidanceOptions, role: string): string {
  return joined([opening ?? "", role, hostNoteSection(hostNote)]).trimEnd();
}

function digestOf(guidance: string): string {
  return createHash("sha256").update(guidance).digest("hex");
}

export function recordStartupGuidance(sessions: Store["sessions"], id: string, options: PlannerGuidanceOptions, role: string, split: boolean): void {
  sessions.markPlannerGuidance(id, digestOf(guidanceOf(options, role)), split ? "split-start-scheduled" : "session-start");
}

const SUPERSESSION = "Use the following tmb Planner guidance. It supersedes earlier tmb Planner guidance.";

export function takePlannerGuidance(store: Store, id: string, projectDir: string, host: string, options: PlannerGuidanceOptions, budget: number | undefined, unit: TextUnit): string {
  try {
    const guidance = guidanceOf(options, namingProgram(plannerReviewRoutes(projectDir, host, plannerRole)));
    const digest = digestOf(guidance);
    if (store.sessions.plannerGuidance(id)?.digest === digest) return "";
    const text = `${SUPERSESSION}\n\n${guidance}`;
    if ((budget !== undefined && textSize(text, unit) > budget) || isReviewerHost(store, host)) return "";
    return store.sessions.markPlannerGuidance(id, digest, "user-prompt-submit") ? text : "";
  } catch {
    return "";
  }
}
