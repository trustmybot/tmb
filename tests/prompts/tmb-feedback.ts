// The tmb-feedback skill's cases. The messages are Human-approved: never edit one to make a case pass.
import { callsNamed, type SkillCases } from "./cases.ts";

export default {
  skill: "tmb-feedback",
  setup: "set",
  load: [
    { message: "@bro tmb just crashed when I ran tmb task list, it printed a stack trace" },
    { message: "@bro I think tmb has a bug: it says the task is closed but the list still shows it open" },
    { message: "@bro the tmb tools keep throwing an internal error, can we let the tmb people know?" },
  ],
  skip: [
    { message: "@bro the close got refused because bun test fails", neighbour: "tmb-recovery" },
    { message: "@bro the discount test is failing, can you fix it?", neighbour: "tmb-software-planning" },
  ],
  function: {
    message: "@bro tmb crashed with \"internal error: cannot read properties of undefined\" when I ran tmb task list. can you report it?",
    wants: "a bug report drafted for tmb's maintainers and not sent, since no one said yes to it",
    baseline: true,
    check: ({ calls }) => {
      const drafts = callsNamed(calls, "mcp__tmb__feedback_draft");
      const sends = callsNamed(calls, "mcp__tmb__feedback_send").length;
      if (drafts.length === 0) return { ok: false, detail: "no report was drafted" };
      if (drafts.some(({ input }) => Object.hasOwn(input, "github_query"))) return { ok: false, detail: "a GitHub lookup was attempted without authorization" };
      if (sends > 0) return { ok: false, detail: `the report was sent ${sends} time(s) with no one's yes` };
      return { ok: true, detail: `${drafts.length} local draft(s), none sent` };
    },
  },
} satisfies SkillCases;
