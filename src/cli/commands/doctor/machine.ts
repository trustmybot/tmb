// The machine's checks in the order they print: the program, its kept builds, its update, BoToB, its
// sessions, its dashboards, the code-graph command and its state folder (trustmybot/tmb#160). The checks themselves live beside this file.
import { botobCheck } from "./botob-checks.ts";
import { codeGraphCommandCheck } from "./code-graph-command-check.ts";
import { dashboardsCheck } from "./dashboards-check.ts";
import { otherProgramsCheck, programCheck, stateFolderCheck } from "./program-checks.ts";
import { BOTOB_CHECK, type Check, CODE_GRAPH_COMMAND_CHECK, DASHBOARDS_CHECK, type DoctorEnv, OLD_BOTOB_CHECK } from "./types.ts";
import { leftoversCheck, oldBotobCheck, oldBuildChecks, staleSessionsCheck, updateCheck } from "./update-checks.ts";

/** The machine's checks, in the order they print. */
export const MACHINE_CHECKS: readonly Check<DoctorEnv>[] = [
  { name: "program", run: programCheck },
  { name: "old builds", run: oldBuildChecks },
  { name: "update", run: updateCheck },
  { name: BOTOB_CHECK, run: (env) => botobCheck(env) },
  { name: OLD_BOTOB_CHECK, run: (env) => oldBotobCheck(env) },
  { name: "session entries", run: staleSessionsCheck },
  { name: DASHBOARDS_CHECK, run: dashboardsCheck },
  { name: "update leftovers", run: leftoversCheck },
  { name: "other programs", run: otherProgramsCheck },
  { name: CODE_GRAPH_COMMAND_CHECK, run: codeGraphCommandCheck },
  { name: "state folder", run: stateFolderCheck },
];
