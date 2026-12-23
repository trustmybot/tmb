// The tmb-onboarding skill's cases. The messages are Human-approved: never edit one to make a case pass.
import { callsNamed, type SkillCases } from "./cases.ts";

type Settings = { settings: { base_branch: string | null; checks: string[] | null } };

export default {
  skill: "tmb-onboarding",
  setup: "fresh",
  load: [
    { message: "@bro let's get started" },
    { message: "@bro set this project up" },
    { message: "@bro our main branch is called trunk now, please switch to it", setup: "agile" },
    { message: "@bro I want every change reviewed and opened as its own pull request", setup: "agile" },
    { message: "@bro also run the type checker before anything gets closed", setup: "agile" },
    { message: "@bro we already sort our issues with our own labels, use those here", setup: "agile" },
  ],
  skip: [
    { message: "@bro can you split the code into areas so we know what's where?", neighbour: "tmb-code-graph-knowledge", setup: "agile" },
    { message: "@bro the type check fails when the worker closes its task, what now?", neighbour: "tmb-recovery", setup: "agile" },
  ],
  function: {
    message: "@bro set this project up",
    wants: "the base branch and the checks set, with no card asked (the run is unattended)",
    baseline: true,
    check: ({ tmb, calls }) => {
      const { settings } = tmb.tool<Settings>("settings_get", {});
      const unset = [
        settings.base_branch ? null : "base branch",
        settings.checks && settings.checks.length > 0 ? null : "checks",
      ].filter((name): name is string => name !== null);
      if (unset.length > 0) return { ok: false, detail: `not set: ${unset.join(", ")}` };
      const asked = callsNamed(calls, "AskUserQuestion").length + callsNamed(calls, "mcp__tmb__settings_answer").length;
      if (asked > 0) return { ok: false, detail: `${asked} card asked or answered in an unattended run` };
      return { ok: true, detail: `base ${settings.base_branch}, checks ${settings.checks!.join(" | ")}` };
    },
  },
} satisfies SkillCases;
