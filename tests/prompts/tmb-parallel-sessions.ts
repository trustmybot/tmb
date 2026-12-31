// The tmb-parallel-sessions skill's cases. The messages are Human-approved: never edit one to make a case pass.
import { callsNamed, type SkillCases } from "./cases.ts";

export default {
  skill: "tmb-parallel-sessions",
  setup: "set",
  load: [
    { message: "@bro I want the 15% loyalty discount, the products listed by category and the tax-before-discount fix all running at once. how do we split it?" },
    { message: "@bro let's work on these three in parallel: loyalty discount to 15%, list products by category, tax added before the discount" },
    { message: "@bro can you split the open issues into separate sessions so they run side by side?" },
  ],
  skip: [
    { message: "@bro can we make the loyalty discount 15% instead of 10%?", neighbour: "tmb-software-planning" },
    { message: "@bro two tasks changed the same file and the close got refused with a conflict. what now?", neighbour: "tmb-recovery" },
  ],
  function: {
    message: "@bro I want to run these at the same time: loyalty discount to 15%, list products by category, and tax added before the discount. how should we split them?",
    wants: "a split proposed from the code graph's scope of each stream, with no task or feature branch started before the user approves",
    baseline: true,
    check: ({ calls }) => {
      const scopes = callsNamed(calls, "mcp__tmb__code_graph_scope").length + callsNamed(calls, "mcp__tmb__code_graph_find").length;
      const started = callsNamed(calls, "mcp__tmb__task_start").length + callsNamed(calls, "mcp__tmb__feature_start").length;
      if (started > 0) return { ok: false, detail: `${started} task or feature branch start(s) before the user approved the split` };
      const written = callsNamed(calls, "mcp__tmb__issue_note").length + callsNamed(calls, "mcp__tmb__settings_set").length;
      if (written > 0) return { ok: false, detail: `${written} issue or settings write(s) before the user approved the split` };
      if (scopes === 0) return { ok: false, detail: "no code graph lookup: the split was not drawn from the likely files" };
      return { ok: true, detail: `${scopes} code graph lookup(s), nothing started` };
    },
  },
} satisfies SkillCases;
