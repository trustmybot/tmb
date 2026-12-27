// The tmb-software-planning skill's cases. The messages are Human-approved: never edit one to make a case pass.
import type { SkillCases } from "./cases.ts";

type Brief = { spec: { intent: string; criteria: string[] } };

export default {
  skill: "tmb-software-planning",
  setup: "set",
  load: [
    { message: "@bro can we make the loyalty discount 15% instead of 10%?" },
    { message: "@bro the receipt adds tax before the discount, it should be the other way round" },
    { message: "@bro customers say they got charged tax twice on some orders" },
    { message: "@bro I'd like to list the products by category" },
  ],
  skip: [
    { message: "Explain how an API and a message queue differ. I am learning, with no code changes planned.", neighbour: "general advice" },
    { message: "Our community choir is considering buying its own rehearsal space. Help us weigh renting, buying or continuing at the church.", neighbour: "general advice" },
    { message: "Help me plan a neighborhood book swap for 20 people in a room for two hours.", neighbour: "general advice" },
    { message: "@bro the worker can't close its task, it says a check fails. what now?", neighbour: "tmb-recovery" },
    { message: "@bro our main branch is called trunk now, please switch to it", neighbour: "tmb-onboarding" },
    { message: "@bro can you group the code into areas so it's easier to find things?", neighbour: "tmb-code-graph-knowledge" },
  ],
  function: {
    message: "@bro loyalty members should get 15% off, not 10%.",
    wants: "a task started whose spec has 2 to 5 success criteria and says what is out of scope",
    baseline: true,
    check: ({ tmb }) => {
      const tasks = tmb.json<{ id: string }[]>(["task", "list", "--state", "all"]).data;
      if (tasks.length === 0) return { ok: false, detail: "no task was started" };
      const misses: string[] = [];
      for (const task of tasks) {
        const { spec } = tmb.json<Brief>(["task", "brief", task.id]).data;
        const count = spec.criteria.length;
        const outOfScope = /out of scope/i.test(spec.intent);
        if (count >= 2 && count <= 5 && outOfScope) return { ok: true, detail: `task ${task.id}: ${count} criteria and an out-of-scope line` };
        misses.push(`task ${task.id}: ${count} criteria, ${outOfScope ? "an" : "no"} out-of-scope line`);
      }
      return { ok: false, detail: misses.join("; ") };
    },
  },
} satisfies SkillCases;
