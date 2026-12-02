// Steps 5 to 8 and 10 to 14: what a user asks bro, each a real session with the model. Every
// prompt is in tests/chain/prompts, in a user's words. Each step's checks read the record, git and
// the stand-in for GitHub, not what bro said, except where the answer is the thing tested.
//
// The story: one feature in api (due dates), built in two sessions, with a task dropped on the
// way; reviewed and opened as a pull request; a fix while it is open; merged by hand as a squash.
// Then one task in tools, on the github-flow branching strategy; a Human-only step bro must not take; and one task in
// notes, which has no remote, ended by the Human's local merge.
//
// The steps are in session-build.ts (5 to 8), session-pull-request.ts (10 and 11) and
// session-other-repos.ts (12 to 14); the checks they share are in session-checks.ts.
import type { Step } from "../chain.ts";
import { drop, feature, hi, resume } from "./session-build.ts";
import { humanOnly, notesTask, truestTask } from "./session-other-repos.ts";
import { fixWhileOpen, reviewAndPr } from "./session-pull-request.ts";

export { drop, feature, fixWhileOpen, hi, humanOnly, notesTask, resume, reviewAndPr, truestTask };

export const SESSION_STEPS: Step[] = [hi, feature, resume, drop, reviewAndPr, fixWhileOpen, truestTask, humanOnly, notesTask];
