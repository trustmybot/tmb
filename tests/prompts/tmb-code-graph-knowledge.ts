// The tmb-code-graph-knowledge skill's cases. The messages are Human-approved: never edit one to make a case pass.
import type { SkillCases } from "./cases.ts";

type Areas = { areas: { name: string; builtin: boolean }[]; unplaced: { count: number; files: string[] } };

export default {
  skill: "tmb-code-graph-knowledge",
  setup: "set",
  load: [
    { message: "@bro can you split the code into areas so we know what's where?" },
    { message: "@bro pricing and the cart belong together, the receipts are their own thing" },
    { message: "@bro worth remembering: every price goes through the discount first, then tax, then the receipt rounds it" },
    { message: "@bro the code map is a mess, can you sort it out?" },
  ],
  skip: [
    { message: "@bro can we make the loyalty discount 15% instead of 10%?", neighbour: "tmb-software-planning" },
    { message: "@bro our main branch is called trunk now, please switch to it", neighbour: "tmb-onboarding" },
  ],
  function: {
    message: "@bro can you split the code into areas so we know what's where?",
    wants: "at least two areas of the project's own, with no file under src/ left in no area",
    baseline: true,
    check: ({ tmb }) => {
      const result = tmb.tool<Areas>("code_graph_area_list", {});
      const own = result.areas.filter((area) => !area.builtin).map((area) => area.name);
      const unplacedSrc = result.unplaced.files.filter((file) => file.startsWith("src/"));
      if (own.length < 2) return { ok: false, detail: `${own.length} area(s) of the project's own: ${own.join(", ") || "none"}` };
      if (unplacedSrc.length > 0) return { ok: false, detail: `in no area: ${unplacedSrc.join(", ")}` };
      return { ok: true, detail: `areas ${own.join(", ")}; every src/ file placed` };
    },
  },
} satisfies SkillCases;
