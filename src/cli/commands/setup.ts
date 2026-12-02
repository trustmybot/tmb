// Preparing a project for tmb: `tmb init` wires tmb in and asks nothing; the planner's onboarding
// sets the settings at its first session. Init reaches a host only through the adapter interface,
// so it names none.
import { type InitOutcome, InitRun, type SetupOptions } from "./setup/index.ts";

export { type InitOutcome, SetupError, type SetupFlags, type SetupOptions } from "./setup/index.ts";
export type { Ask } from "../program/index.ts";

/** `tmb init`. Throws SetupError or SettingError, before writing anything when it can; names the files of tmb's the Human edited, which fail it. */
export function runInit(options: SetupOptions): Promise<InitOutcome> {
  return new InitRun(options).run();
}
