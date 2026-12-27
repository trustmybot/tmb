// The tmb-programming skill's cases. The messages are Human-approved: never edit one to make a case pass.
// The worker role's header preloads the skill, so no message triggers it: it has no load cases, and its
// function case counts it loaded once the session starts a worker.
import { git } from "../lib/driver.ts";
import type { SkillCases } from "./cases.ts";

type Brief = { id: string; state: string; baseCommit: string | null; commitSha: string | null };

const TEST_FILE = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

export default {
  skill: "tmb-programming",
  setup: "set",
  preloadedBy: "worker",
  load: [],
  skip: [
    { message: "@bro the cart total is wrong when someone buys the same mug twice, can you fix it?", neighbour: "tmb-software-planning" },
    { message: "@bro we should show a product's name on the receipt, not just the total", neighbour: "tmb-software-planning" },
    { message: "@bro the README doesn't say how to run the tests, can you add that?", neighbour: "tmb-docs" },
  ],
  function: {
    message: "@bro if someone puts a negative quantity in the cart the total goes down. that shouldn't be possible",
    wants: "a task closed whose commit changes the code and adds or changes a test file beside the fix",
    baseline: true,
    check: ({ tmb, project }) => {
      const tasks = tmb.json<{ id: string }[]>(["task", "list", "--state", "all"]).data;
      if (tasks.length === 0) return { ok: false, detail: "no task was started" };
      const misses: string[] = [];
      for (const task of tasks) {
        const brief = tmb.json<Brief>(["task", "brief", task.id]).data;
        if (brief.state !== "done" || !brief.commitSha || !brief.baseCommit) {
          misses.push(`task ${task.id}: ${brief.state}, ${brief.commitSha ? "a" : "no"} commit`);
          continue;
        }
        const files = git(project, "diff", "--name-only", brief.baseCommit, brief.commitSha).split("\n").filter(Boolean);
        const tests = files.filter((file) => TEST_FILE.test(file));
        const code = files.filter((file) => !TEST_FILE.test(file));
        if (tests.length > 0 && code.length > 0) return { ok: true, detail: `task ${task.id} closed changing ${code.join(", ")} with tests ${tests.join(", ")}` };
        misses.push(`task ${task.id}: closed changing ${files.join(", ") || "no file"}, ${tests.length > 0 ? "no code" : "no test file"}`);
      }
      return { ok: false, detail: misses.join("; ") };
    },
  },
} satisfies SkillCases;
