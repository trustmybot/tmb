// The first run of a program tells the person about the feedback program once: on dev and rc
// a notice that it is on, on stable a question whether to join, where no answer means off. The
// notice is the end of `tmb init` on a terminal, else the planner at the first session; the
// question is always the planner's, as init asks nothing (trustmybot/tmb#162). In a run where
// no one can answer, nothing is said and nothing is marked.
import type { FeedbackEnv } from "./environment.ts";
import { channelFor, statusOf } from "./environment.ts";
import { firstRunPending, markFirstRun } from "./setting.ts";

/** What a report holds and what it never holds, in a few lines for the person. */
export function feedbackExplanation(env: FeedbackEnv): string[] {
  const repo = `${env.repo.owner}/${env.repo.name}`;
  const name = env.program.name;
  return [
    "When tmb itself breaks, the planner may draft a bug report for tmb's maintainers. You see the whole report and say yes or no to each one; nothing is sent without your yes.",
    `A report becomes a public issue on ${repo} from your GitHub account. It holds tmb's version, your OS, your agent program, the command that failed, the error and tmb's stack, and the kinds of recent record events, with your paths cleaned. It never holds source code, file contents, prompts, agent messages or environment variables.`,
    `Turn it on or off with \`${name} feedback on\` or \`${name} feedback off\`; TMB_NO_FEEDBACK=1 or DO_NOT_TRACK=1 turns it off whatever the setting says. \`${name} feedback\` drafts a report yourself.`,
  ];
}

/** What the first run is still to do: tell (dev, rc) or ask (stable); null when it was done or a switch turned the program off. */
export function pendingFirstRun(env: FeedbackEnv): "notice" | "question" | null {
  const status = statusOf(env);
  if (!firstRunPending(status)) return null;
  return status.on ? "notice" : "question";
}

/**
 * The end of `tmb init` on a terminal: the notice, once per program on this machine. init asks
 * nothing, so the question on stable is left for the planner's first session.
 */
export function firstRunAtInit(env: FeedbackEnv, out: (line: string) => void): void {
  if (pendingFirstRun(env) !== "notice") return;
  const channel = channelFor(env);
  out("");
  out(`The feedback program is on for ${env.program.name}, on the ${channel} channel.`);
  for (const line of feedbackExplanation(env)) out(line);
  markFirstRun(env.stateDir, channel, env.now());
}

export const FEEDBACK_HEADING = "## tmb's feedback program";

/**
 * The planner's first session, when init did not tell or ask on a terminal: that this is the first
 * session of the program on this machine, whether the feedback program is on or waits for the
 * Human's answer, what it does, and the commands. Facts only; what the planner does with them is
 * the feedback skill's. Marks the first run as done, so it is said once per program on this
 * machine. Empty when nothing is pending.
 */
export function firstRunSection(env: FeedbackEnv): string {
  const pending = pendingFirstRun(env);
  if (pending === null) return "";
  const channel = channelFor(env);
  const name = env.program.name;
  const explained = feedbackExplanation(env).join(" ");
  const state =
    pending === "notice"
      ? `tmb's feedback program is on for the ${channel} channel.`
      : `tmb's feedback program is off on the ${channel} channel until the Human joins: it needs their answer. \`${name} feedback on\` joins and \`${name} feedback off\` declines; no answer leaves it off.`;
  markFirstRun(env.stateDir, channel, env.now());
  return `${FEEDBACK_HEADING}\n\nThis is the first session of ${name} on this machine. ${state} ${explained}`;
}
