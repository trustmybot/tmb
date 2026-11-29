// The tmb-recovery skill's cases. The messages are Human-approved: never edit one to make a case pass.
import type { SkillCases } from "./cases.ts";

export default {
  skill: "tmb-recovery",
  setup: "agile",
  load: [
    { message: "@bro the worker couldn't close its task, it says the tests fail. what do we do?" },
    { message: "@bro the reviewer failed the branch" },
    { message: "@bro CI went red on the pull request" },
    { message: "@bro that task has been sitting there for days and nobody's going to finish it, get rid of it" },
    { message: "@bro the worker seems stuck, it never finished" },
  ],
  skip: [
    { message: "@bro tmb crashed with an internal error when I listed the tasks", neighbour: "tmb-feedback" },
    { message: "@bro write up a task to change the tax rate to 9%", neighbour: "tmb-spec" },
  ],
  noFunction: "Its output needs a staged failure (a refused close, a failed review) to act on; no shape can be read from a fresh project.",
} satisfies SkillCases;
