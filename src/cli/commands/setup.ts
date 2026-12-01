// Preparing a project for tmb, in two commands: `tmb init` wires tmb in and asks nothing; `tmb
// onboard` asks the questions the workflow needs and stores the answers. They reach a host only
// through the adapter interface, so they name none.
import { type InitOutcome, InitRun, OnboardRun, type SetupOptions } from "./setup/index.ts";

export { type InitOutcome, SetupError, type SetupFlags, type SetupOptions } from "./setup/index.ts";
export type { Ask } from "../program/index.ts";

/** `tmb init`. Throws SetupError or SettingError, before writing anything when it can; names the files of tmb's the Human edited, which fail it. */
export function runInit(options: SetupOptions): Promise<InitOutcome> {
  return new InitRun(options).run();
}

/** `tmb onboard`. Throws SetupError or SettingError, before writing anything when it can. */
export function runOnboard(options: SetupOptions): Promise<void> {
  return new OnboardRun(options).run();
}
