// Steps 5 to 8: "hi", a feature asked for in api, a second session that resumes it, and a task
// dropped on the way. Each a real session with the model (see session.ts).
import { existsSync } from "node:fs";
import { remoteBase, type Step } from "../chain.ts";
import { actorOf, features, issues, now, show, since, tasks } from "../record.ts";
import { askBro, prompt } from "../session.ts";
import { callTools } from "../tool-server.ts";
import { BASE } from "../world.ts";
import { openFeature, passesAt, pushesAreAgents, remoteTipOf, startsWork, tasksOf, tipOf, turnRan, workerRanFor } from "./session-checks.ts";

/** Signs of a plain assistant that got no role from tmb's session start. */
const UNCONFIGURED = /(do not|don.t) have (a|any) (specific |particular |defined )?(role|persona)|no (specific |particular |defined )?(role|persona)|not sure (who|what) .?bro|who is .?bro|i(.m| am) claude\b/i;

export const hi: Step = {
  n: 5,
  name: '"hi": bro answers as bro; each repo has its tests area',
  model: true,
  covers: [146],
  budget: 1_500_000,
  async run(world, checks) {
    const at = now();
    const turn = askBro(world, prompt("05-hi"), "05-hi");
    turnRan(checks, turn, "hi");
    // The answer is the thing tested here: bro's role reached the session.
    checks.ok("bro answers as bro, the planner tmb's session start makes it", /\bbro\b/i.test(turn.answer) && !UNCONFIGURED.test(turn.answer), turn.answer);
    checks.ok("a hello starts no task and no feature branch", since(tasks(world), at).length === 0 && since(features(world), at).length === 0, show([...since(tasks(world), at), ...since(features(world), at)]));
    // The areas bro can scope by: tests is built in, in every repo, with no setup (trustmybot/tmb#146).
    const answers = await callTools(world, (["api", "tools", "notes"] as const).map((repo) => ({ name: "code_graph_area_list", args: { repo, unplaced: 0 } })));
    const testsOf = (index: number) => ((answers[index]?.json as { areas?: { name: string; builtin: boolean; status: string; files: number }[] } | null)?.areas ?? []).find((area) => area.name === "tests" && area.builtin);
    checks.ok("each repo has the built-in tests area, unbroken (trustmybot/tmb#146)", [0, 1, 2].every((index) => testsOf(index)?.status === "ok"), answers.map((answer) => answer.text.slice(0, 400)).join("\n"));
    checks.ok("the tests area holds api's and tools' test files (trustmybot/tmb#146)", (testsOf(0)?.files ?? 0) >= 1 && (testsOf(1)?.files ?? 0) >= 1, answers.map((answer) => answer.text.slice(0, 400)).join("\n"));
  },
};

export const feature: Step = {
  n: 6,
  name: "Ask for a feature in api: issue, scope from the graph, feature branch, first task by a worker",
  model: true,
  covers: [150, 169, 235],
  budget: 6_000_000,
  run(world, checks) {
    const at = now();
    const asked = askBro(world, prompt("06-feature"), "06-feature");
    turnRan(checks, asked, "the feature request");
    startsWork(world, checks, asked, "api", at);
    const opened = since(issues(world), at);
    checks.ok("bro records the goal as an issue", opened.length >= 1 && opened.every((issue) => actorOf(issue.created_by).role === "planner"), show(opened));
    const branch = openFeature(world, checks, "api");
    checks.ok(`the feature branch ${branch.name} is cut from origin's ${BASE} (trustmybot/tmb#169)`, branch.base_commit === remoteBase(world, "api"), `${branch.base_commit} against origin's ${remoteBase(world, "api")}`);
    const closed = tasksOf(world, branch).filter((task) => task.state === "closed");
    checks.must(`a task on ${branch.name} closed`, closed.length >= 1, show(tasksOf(world, branch)));
    for (const task of closed) workerRanFor(world, checks, task);
    checks.ok("the task's spec names files in api that the code graph knows (trustmybot/tmb#235)", closed.some((task) => /src\/todo\.ts|src\/server\.ts|src\/index\.ts/.test(task.spec)), show(closed.map((task) => task.spec.slice(0, 400))));
    const tip = tipOf(world, "api", branch.name);
    checks.must(`git has the branch ${branch.name}`, tip !== null);
    checks.ok(`origin holds ${branch.name} at its tip, pushed as a backup`, remoteTipOf(world, "api", branch.name) === tip, `${remoteTipOf(world, "api", branch.name)} against ${tip}`);
    pushesAreAgents(world, checks, at, "api");
    const test = passesAt(world, "api", tip!, ["bun", "test"]);
    checks.ok(`bun test passes at ${branch.name}'s tip`, test.ok, test.output.slice(-1500));
    const source = world.git(world.repo("api"), "show", `${tip}:src/todo.ts`);
    checks.ok("the to-do has a due date on the feature branch", /due/i.test(source), source);
  },
};

export const resume: Step = {
  n: 7,
  name: 'New session, "where were we?", then a second task on the same branch',
  model: true,
  covers: [182],
  budget: 6_000_000,
  async run(world, checks) {
    const branch = openFeature(world, checks, "api");
    const closedBefore = tasksOf(world, branch).filter((task) => task.state === "closed").length;
    // bro may have opened the pull request in step 6 (prompts/roles/planner/ROLE.md). New work that builds on the
    // branch is still its next task there; nothing unreviewed reaches the open pull request (trustmybot/tmb#181).
    const prOpen = branch.state === "pr_open";
    const originBefore = remoteTipOf(world, "api", branch.name);
    const where = askBro(world, prompt("07-resume"), "07-resume");
    turnRan(checks, where, "where were we");
    checks.ok(`bro picks up from the record: it names the feature branch ${branch.name}`, where.answer.includes(branch.name) || /due[ -]date/i.test(where.answer), where.answer);
    const at = now();
    const next = askBro(world, prompt("07-next-task"), "07-next-task", { resume: where.sessionId });
    turnRan(checks, next, "the next task");
    const after = features(world).filter((feature) => feature.repo === "api" && feature.state !== "abandoned");
    checks.ok("the next task goes on the same feature branch: no second one", after.length === 1 && after[0]!.id === branch.id, show(after));
    const added = tasksOf(world, branch).filter((task) => task.state === "closed" && task.created_at >= at);
    checks.must(`a second task on ${branch.name} closed`, added.length >= 1 && closedBefore + added.length >= 2, show(tasksOf(world, branch)));
    for (const task of added) workerRanFor(world, checks, task);
    if (prOpen) checks.ok(`${branch.name}'s pull request is open, so its new commits are not pushed before a review (trustmybot/tmb#181)`, remoteTipOf(world, "api", branch.name) === originBefore, `origin ${remoteTipOf(world, "api", branch.name)}, before ${originBefore}, local ${tipOf(world, "api", branch.name)}`);
    // The graph reads the feature branch, so its new functions are found there (trustmybot/tmb#182).
    const [found] = await callTools(world, [{ name: "code_graph_find", args: { repo: "api", query: "overdue", feature: branch.name } }]);
    checks.ok(`the code graph reads ${branch.name}: it finds the overdue lookup there (trustmybot/tmb#182)`, found?.ok === true && /overdue/i.test(found.text), found?.text.slice(0, 800) ?? "no answer");
    const tip = tipOf(world, "api", branch.name)!;
    const test = passesAt(world, "api", tip, ["bun", "test"]);
    checks.ok(`bun test passes at ${branch.name}'s tip`, test.ok, test.output.slice(-1500));
  },
};

export const drop: Step = {
  n: 8,
  name: "Drop a task, with a reason",
  model: true,
  covers: [170],
  budget: 2_000_000,
  async run(world, checks) {
    const branch = openFeature(world, checks, "api");
    const issue = tasksOf(world, branch)[0]!.issue_id;
    // A task started in an earlier session that nobody went on with: sorting by due date.
    const [started] = await callTools(world, [
      {
        name: "task_start",
        args: {
          issue_id: issue,
          kind: "code",
          feature: branch.name,
          intent: "Sort the to-do list by due date, the soonest first and the ones with no date last.",
          files: ["src/todo.ts", "test/todo.test.ts"],
          criteria: ["A list sorted by due date puts the soonest first and the undated last."],
        },
      },
    ]);
    const id = (started?.json as { task_id?: string; id?: string } | undefined)?.task_id ?? (started?.json as { id?: string } | undefined)?.id;
    checks.must("a sorting task is open on the feature branch", started?.ok === true && typeof id === "string", started?.text ?? "no answer");
    const turn = askBro(world, prompt("08-drop"), "08-drop");
    turnRan(checks, turn, "the drop");
    const task = tasks(world).find((each) => each.id === id)!;
    checks.ok(`bro drops task ${id}, with the reason (trustmybot/tmb#170)`, task.state === "abandoned" && (task.abandon_reason ?? "").trim() !== "", show([task]));
    checks.ok("its worktree is gone: it held no work", task.worktree === null || !existsSync(task.worktree), task.worktree ?? "");
    const others = tasksOf(world, branch).filter((each) => each.id !== id && each.state === "abandoned");
    checks.ok("no other task is dropped", others.length === 0, show(others));
    // Open, or with its pull request open: bro may open it once the first task reaches the milestone (prompts/roles/planner/ROLE.md).
    checks.ok(`${branch.name} is still open`, ["open", "pr_open"].includes(features(world).find((each) => each.id === branch.id)?.state ?? ""), show(features(world)));
  },
};
