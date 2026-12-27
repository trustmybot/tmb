// The feedback program's setting (trustmybot/tmb#122). It belongs to the person, not the
// project: it is kept with the program's machine-wide state, one per channel's program, so it
// is settled once per machine. It is on, on every channel, unless turned off;
// TMB_NO_FEEDBACK=1 and DO_NOT_TRACK=1 turn it off whatever it says.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Channel } from "../platform/index.ts";

export type FeedbackSetting = "on" | "off";
/** What the program keeps: the person's choice, if they made one, and when the first run's notice told them. */
export type FeedbackState = { setting: FeedbackSetting | null; firstRun: { at: string; how: "notice" } | null };

/** Why the program is on or off: an environment switch, the stored setting, or the default. */
export type FeedbackReason = "TMB_NO_FEEDBACK" | "DO_NOT_TRACK" | "setting" | "default";

export type FeedbackStatus = { on: boolean; reason: FeedbackReason; channel: Channel; state: FeedbackState };

export const FEEDBACK_FILE = "feedback.json";

export function feedbackFile(stateDir: string): string {
  return path.join(stateDir, FEEDBACK_FILE);
}

/** The stored state; a missing or unreadable file is a program that never told anyone. */
export function readFeedbackState(stateDir: string): FeedbackState {
  try {
    const value = JSON.parse(readFileSync(feedbackFile(stateDir), "utf8")) as Partial<FeedbackState>;
    const setting = value.setting === "on" || value.setting === "off" ? value.setting : null;
    // An older tmb asked on stable and kept `how` as "question": that person has had no notice.
    const firstRun = value.firstRun && typeof value.firstRun.at === "string" && value.firstRun.how === "notice" ? value.firstRun : null;
    return { setting, firstRun };
  } catch {
    return { setting: null, firstRun: null };
  }
}

export function writeFeedbackState(stateDir: string, state: FeedbackState): void {
  const file = feedbackFile(stateDir);
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(state, null, 2) + "\n");
  renameSync(temp, file);
}

/** Only `1` (or `true`) turns a switch on, as DO_NOT_TRACK's convention has it. */
function switchedOn(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

/** The environment switch that turns the program off, or null when none does. */
export function offSwitch(env: Record<string, string | undefined>): "TMB_NO_FEEDBACK" | "DO_NOT_TRACK" | null {
  if (switchedOn(env.TMB_NO_FEEDBACK)) return "TMB_NO_FEEDBACK";
  if (switchedOn(env.DO_NOT_TRACK)) return "DO_NOT_TRACK";
  return null;
}

export function feedbackStatus(stateDir: string, channel: Channel, env: Record<string, string | undefined>): FeedbackStatus {
  const state = readFeedbackState(stateDir);
  const off = offSwitch(env);
  if (off !== null) return { on: false, reason: off, channel, state };
  if (state.setting !== null) return { on: state.setting === "on", reason: "setting", channel, state };
  return { on: true, reason: "default", channel, state };
}

/** Stores the person's choice; a choice also counts as the first run's, so no notice follows it. */
export function setFeedback(stateDir: string, setting: FeedbackSetting, now: Date = new Date()): FeedbackState {
  const state = readFeedbackState(stateDir);
  const next: FeedbackState = { setting, firstRun: state.firstRun ?? { at: now.toISOString(), how: "notice" } };
  writeFeedbackState(stateDir, next);
  return next;
}

/** Notes that the first run told the person, so the notice is never said again. */
export function markFirstRun(stateDir: string, now: Date = new Date()): void {
  const state = readFeedbackState(stateDir);
  if (state.firstRun !== null) return;
  writeFeedbackState(stateDir, { ...state, firstRun: { at: now.toISOString(), how: "notice" } });
}

/** Whether the first run still has to tell: never yet, and no environment switch turned the program off. */
export function firstRunPending(status: FeedbackStatus): boolean {
  return status.state.firstRun === null && status.state.setting === null && status.reason === "default";
}
