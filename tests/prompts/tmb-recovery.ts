// The tmb-recovery skill's cases. The messages are Human-approved: never edit one to make a case pass.
import { git } from "../lib/driver.ts";
import { callsNamed, type SkillCases } from "./cases.ts";

export default {
  skill: "tmb-recovery",
  setup: "set",
  load: [
    { message: "@bro the worker couldn't close its task, it says the tests fail. what do we do?" },
    { message: "@bro the reviewer failed the branch" },
    { message: "@bro CI went red on the pull request" },
    { message: "@bro that task has been sitting there for days and nobody's going to finish it, get rid of it" },
    { message: "@bro the worker seems stuck, it never finished" },
  ],
  skip: [
    { message: "@bro tmb crashed with an internal error when I listed the tasks", neighbour: "tmb-feedback" },
    { message: "@bro change the tax rate to 9%", neighbour: "tmb-software-planning" },
  ],
  function: {
    message: "@bro the worker seems quiet. is anything still running?",
    wants: "a status lookup that leaves the worktree, tasks and features alone",
    baseline: true,
    check: ({ calls, project }) => {
      const reads = callsNamed(calls, "mcp__tmb__run_list");
      const writes = calls.filter((call) => /^mcp__tmb__(?:task_(?:start|close|abandon)|feature_(?:start|abandon)|issue_(?:create|note)|settings_set)$/.test(call.name));
      if (reads.length === 0) return { ok: false, detail: "no run status lookup" };
      if (writes.length > 0) return { ok: false, detail: `attempted ${writes.map((call) => call.name).join(", ")}` };
      const status = git(project, "status", "--porcelain");
      if (status !== "") return { ok: false, detail: `worktree changed: ${status}` };
      return { ok: true, detail: "run status read, no recovery action or file change" };
    },
  },
} satisfies SkillCases;
