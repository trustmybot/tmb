// The tmb-onboarding skill's cases. The messages are Human-approved: never edit one to make a case pass.
import type { SkillCases } from "./cases.ts";

type Settings = { settings: { base_branch: string | null; review_mode: string | null; checks: string[] | null } };

export default {
  skill: "tmb-onboarding",
  setup: "fresh",
  load: [
    { message: "@bro let's get started" },
    { message: "@bro set this project up" },
    { message: "@bro our main branch is called trunk now, please switch to it", setup: "agile" },
    { message: "@bro I want every change reviewed and opened as its own pull request", setup: "agile" },
    { message: "@bro also run the type checker before anything gets closed", setup: "agile" },
  ],
  skip: [
    { message: "@bro can you split the code into areas so we know what's where?", neighbour: "tmb-code-graph-knowledge", setup: "agile" },
    { message: "@bro the type check fails when the worker closes its task, what now?", neighbour: "tmb-recovery", setup: "agile" },
  ],
  function: {
    message: "@bro set this project up",
    wants: "the base branch, the checks and the review mode all set",
    baseline: true,
    check: ({ tmb }) => {
      const { settings } = tmb.tool<Settings>("settings_get", {});
      const unset = [
        settings.base_branch ? null : "base branch",
        settings.checks && settings.checks.length > 0 ? null : "checks",
        settings.review_mode ? null : "review mode",
      ].filter((name): name is string => name !== null);
      if (unset.length > 0) return { ok: false, detail: `not set: ${unset.join(", ")}` };
      return { ok: true, detail: `base ${settings.base_branch}, checks ${settings.checks!.join(" | ")}, review mode ${settings.review_mode}` };
    },
  },
} satisfies SkillCases;
