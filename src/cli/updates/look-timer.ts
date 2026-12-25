// When an open session has the installed program look for a newer build (docs/flows/1_INSTALL.md, "An
// open session looks for updates"). The look runs in the installed program, in a process of its own: a session's front may still
// run an older build, which cannot tell what replaces the installed one.
import type { ActivityProbe } from "../../engine/index.ts";
import { startAlone } from "./installed-code-graph.ts";
import { isLookIntervalOver } from "./release-channel.ts";
import { readUpdateMode } from "./update-mode.ts";
import type { Updater } from "./updater.ts";

/** The hidden command that looks for a newer build and does what the update mode says. */
export const LOOK_FOR_UPDATE = "look-for-update";

/** How often a front asks whether a look is due: a few small files are read each time. */
const TICK_MS = 30_000;

/** Has the installed program look for a newer build when one is due and can claim its interval, waiting for nothing. Never throws. */
export function startLookWhenDue(updater: Updater, env: NodeJS.ProcessEnv): void {
  try {
    if (updater.lookDue() && updater.canClaimLook()) startAlone(updater.options.target!, [LOOK_FOR_UPDATE], env);
  } catch {
    // The next prompt or tick asks again.
  }
}

/** What differs in a test. */
export type LookTimerPorts = { tickMs?: number; now?: () => number; start?: () => void };

/**
 * Asks now, and then on a timer that never keeps the process alive, whether a look is due and any session
 * open on this machine is in use, as `probe` tells, and starts the look then. Returns what stops it.
 */
export function followUpdates(updater: Updater, env: NodeJS.ProcessEnv, probe: ActivityProbe, ports: LookTimerPorts = {}): () => void {
  const { tickMs = TICK_MS, now = Date.now, start = () => startAlone(updater.options.target!, [LOOK_FOR_UPDATE], env) } = ports;
  if (!updater.active) return () => {};
  let startedAt = -Infinity;
  const tick = () => {
    try {
      const at = now();
      // An installed program that cannot start, or knows no such command, claims nothing: it is not started at every tick.
      if (!isLookIntervalOver(startedAt, at, updater.channel) || !updater.lookDue(at) || !updater.inUse(probe, at)) return;
      startedAt = at;
      start();
    } catch {
      // A state folder that cannot be read now may be at the next tick.
    }
  };
  tick();
  const timer = setInterval(tick, tickMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** In mode `notify`, what the planner tells the Human of a build that is kept and not installed, once per build on this machine; else null. */
export function updateNotice(updater: Updater): string | null {
  if (!updater.active || readUpdateMode(updater.options.stateDir).mode !== "notify") return null;
  const staged = updater.staged();
  if (staged === null || !updater.firstNoticeOf(staged.version)) return null;
  const { name } = updater.program;
  return `Tell the Human this in your next answer, once: ${name} ${staged.version} is ready to install; ${updater.options.version} is installed. Run \`${name} update\` on the Human's yes.`;
}
