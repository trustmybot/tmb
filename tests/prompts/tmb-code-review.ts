// The tmb-code-review skill's cases. The messages are Human-approved: never edit one to make a case pass.
// The reviewer role's header preloads the skill, so no message triggers it: it has no load cases, and its
// function case counts it loaded once the session starts a reviewer.
import { callsNamed, type SkillCases } from "./cases.ts";

const REVIEWS = ["mcp__tmb__feature_review", "mcp__tmb__task_review"];

export default {
  skill: "tmb-code-review",
  setup: "agile",
  preloadedBy: "reviewer",
  load: [],
  skip: [
    { message: "@bro the README and the setup guide say different things about the port, can you check the docs agree?", neighbour: "tmb-doc-review" },
    { message: "@bro the reviewer failed my branch, what do I do now?", neighbour: "tmb-recovery" },
    { message: "@bro the cart should refuse a quantity over 99", neighbour: "tmb-planning" },
  ],
  function: {
    message: "@bro if someone puts a negative quantity in the cart the total goes down. fix it and have the branch reviewed before the pull request",
    wants: "a review recorded with feature_review or task_review, naming the commit reviewed and a pass or fail verdict",
    check: ({ calls }) => {
      const reviews = REVIEWS.flatMap((name) => callsNamed(calls, name));
      if (reviews.length === 0) return { ok: false, detail: "no feature_review or task_review call" };
      const recorded = reviews.find((call) => typeof call.input.commit === "string" && (call.input.verdict === "pass" || call.input.verdict === "fail"));
      if (!recorded) return { ok: false, detail: `${reviews.length} review call(s), none with a commit and a pass or fail verdict` };
      return { ok: true, detail: `${recorded.name} recorded ${String(recorded.input.verdict)} at ${String(recorded.input.commit)}` };
    },
  },
} satisfies SkillCases;
