// Every one of doctor's checks, run in the order they print.
import { MACHINE_CHECKS } from "./machine.ts";
import { projectFindings, runEach } from "./project.ts";
import type { DoctorEnv, Finding } from "./types.ts";

/** Every check's findings, the machine's first; `skip` names checks to leave out. */
export function runChecks(env: DoctorEnv, skip: ReadonlySet<string> = new Set()): Finding[] {
  return [...runEach(MACHINE_CHECKS, "machine", env, skip), ...projectFindings(env, skip)];
}
