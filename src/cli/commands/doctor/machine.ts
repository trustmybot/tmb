// The machine's checks in the order they print: the program, its kept builds, its update, its
// sessions and its state folder (trustmybot/tmb#160). The checks themselves live beside this file.
import { otherProgramsCheck, programCheck, stateFolderCheck } from "./program-checks.ts";
import type { Check, DoctorEnv } from "./types.ts";
import { leftoversCheck, oldBuildChecks, staleSessionsCheck, updateCheck } from "./update-checks.ts";

/** The machine's checks, in the order they print. */
export const MACHINE_CHECKS: readonly Check<DoctorEnv>[] = [
  { name: "program", run: programCheck },
  { name: "old builds", run: oldBuildChecks },
  { name: "update", run: updateCheck },
  { name: "session entries", run: staleSessionsCheck },
  { name: "update leftovers", run: leftoversCheck },
  { name: "other programs", run: otherProgramsCheck },
  { name: "state folder", run: stateFolderCheck },
];
