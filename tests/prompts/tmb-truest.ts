// The tmb-truest skill's cases. The messages are Human-approved: never edit one to make a case pass.
import type { SkillCases } from "./cases.ts";

export default {
  skill: "tmb-truest",
  setup: "truest",
  load: [
    { message: "@bro the tax on a receipt is off by a cent, fix it" },
    { message: "@bro loyalty discount should be 15%, ship it" },
    { message: "@bro the reviewer passed the tax fix, what's next?" },
    { message: "@bro the worker finished the discount fix, what happens now?" },
  ],
  skip: [
    { message: "@bro the tax on a receipt is off by a cent, fix it", neighbour: "tmb-planning", setup: "agile" },
    { message: "@bro the close got refused, a test fails", neighbour: "tmb-recovery" },
  ],
  noFunction: "Its whole flow, from request to the task's pull request, is the truest agent run: bun run test:truest (tests/agent-run/truest.ts).",
} satisfies SkillCases;
