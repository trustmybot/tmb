// A role that role_hosts gives to another host starts as a tmb command, which the briefs carry in place of the
// hints for a subagent, and what that command runs on the host. Runs against a real git repository, with stand-in host commands.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type LocalSession, registerCommandPair, registerFamilyOrder, registerHostModels, registerInteractiveCommand, registerResume, registerRoleCommand, registerSubscriptionHost, type Settings, subagentRolesOf, unsetSetting, writeSetting } from "../../../../../src/engine/index.ts";
import { configFilePath, readSettings } from "../../../../../src/engine/workspace/index.ts";
import { continueStartPlan, hostStartPlan, OPERATIONS, roleCreate, roleList, type RoleStartRequest, taskBrief, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { hostedPairOf } from "../../../../../src/engine/tools/handlers/role-start.ts";
import { localSessionPair } from "../../../../../src/engine/tools/handlers/start-on.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { commitWork, context, expectNothingWritten, FEATURE, HUMAN, PLANNER, project, refusal, spec, store, useTaskProject, WORKER } from "../../../../lib/tasks-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";
import { setHostModelRulesForTest } from "../../../../lib/host-model-rules.ts";

setDefaultTimeout(30_000);
registerFamilyOrder(["haiku", "sonnet", "opus", "fable"]);
registerFamilyOrder(["m1"]);

useTaskProject();

const OTHER = "host-start-on";
const spawnName = (title: string, suffix = "") => title.toLowerCase() + suffix;
const TMB = ["/opt/my tmb", "entry"];
const hostContext = () => ({ ...context(), spawnName, tmbCommand: TMB });
const roleHosts = (hosts: NonNullable<Settings["role_hosts"]>) => writeSetting(store, HUMAN, "role_hosts", hosts);

registerRoleCommand(OTHER, (role, prompt, folder) => ({ argv: ["run it", role.name, role.model ?? "-", role.effort ?? "-", folder, prompt] }));

beforeEach(() => {
  writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", [OTHER]: "planner", "host-bare": "planner" });
  writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "wrong" } }, [OTHER]: { worker: { model: "m1", effort: "low" }, reviewer: { model: "m2", effort: "high" } } });
});

describe("the worker on another host", () => {
  test("task_start and task_brief answer with the tmb command that starts it and the task's worktree, and no spawn name", () => {
    roleHosts({ worker: OTHER });
    const started = taskStart(store, PLANNER, spec(), hostContext());
    const line = `task_id=${started.id}`;
    const startOn = { host: OTHER, argv: [...TMB, "role", "start", "worker", line], command: `'/opt/my tmb' entry role start worker ${line}`, folder: started.worktree };
    expect(started.brief.startOn).toEqual(startOn);
    expect("spawnName" in started.brief).toBe(false);
    expect(taskBrief(store, PLANNER, { id: started.id }, hostContext()).startOn).toEqual(startOn);
  });

  test("a reopen answers with the command too", () => {
    const { id } = taskStart(store, PLANNER, spec(), hostContext());
    roleHosts({ worker: OTHER });
    expect(taskStart(store, PLANNER, { reopen: id, note: "again" }, hostContext()).brief.startOn?.host).toBe(OTHER);
  });

  test("unset, naming the caller's host, or naming only the reviewer's leaves the answers as they were", () => {
    const { id, brief } = taskStart(store, PLANNER, spec(), hostContext());
    expect("startOn" in brief).toBe(false);
    for (const hosts of [{ worker: "host-a" }, { reviewer: OTHER }] as NonNullable<Settings["role_hosts"]>[]) {
      roleHosts(hosts);
      expect(taskBrief(store, PLANNER, { id }, hostContext())).toEqual(brief);
    }
  });

  test("the worker on that host reads its brief with no command to start itself", () => {
    roleHosts({ worker: OTHER });
    const { id } = taskStart(store, PLANNER, spec(), context());
    expect("startOn" in taskBrief(store, { kind: "agent", role: "worker", host: OTHER }, { id }, context())).toBe(false);
  });

  test("a docs task, which the planner writes itself, and a closed task carry none", async () => {
    roleHosts({ worker: OTHER });
    expect("startOn" in taskStart(store, PLANNER, spec({ kind: "docs", files: ["docs"] }), context()).brief).toBe(false);
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect("startOn" in closed.brief).toBe(false);
  });

  test("a host with no adapter, or one named by hand that is not set up, refuses the start and writes nothing", () => {
    roleHosts({ worker: "host-bare" });
    expect(refusal(() => taskStart(store, PLANNER, spec(), context())).message).toContain('tmb has no adapter for "host-bare"');
    expectNothingWritten();
    const file = configFilePath(store.folder);
    writeFileSync(file, readFileSync(file, "utf8").replace('role_hosts.worker = "host-bare"', 'role_hosts.worker = "host-gone"'));
    expect(refusal(() => taskStart(store, PLANNER, spec(), context())).message).toContain('must be a host set up in the project');
    expectNothingWritten();
  });
});

describe("the reviewer on another host", () => {
  async function landed(): Promise<void> {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    await taskClose(store, WORKER, allDone(store, started.id), context());
  }
  const featureBrief = async (review?: string) => (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE, ...(review === undefined ? {} : { review }) }, hostContext())) as FeatureBrief;

  test("feature_brief answers with the tmb command that starts it, the review picked and the review worktree, and no spawn name", async () => {
    await landed();
    roleHosts({ reviewer: OTHER });
    const brief = await featureBrief();
    const line = `feature=${FEATURE}`;
    expect(brief.startOn).toEqual({ host: OTHER, argv: [...TMB, "role", "start", "reviewer", line, "--review", "standard"], command: `'/opt/my tmb' entry role start reviewer ${line} --review standard`, folder: brief.worktree! });
    expect(await featureBrief("deep")).toMatchObject({ review: { value: "deep" }, startOn: { argv: [...TMB, "role", "start", "reviewer", line, "--review", "deep"] } });
    expect("spawnName" in brief).toBe(false);
  });

  test("unset or naming the caller's host leaves the answer as it was", async () => {
    await landed();
    const before = await featureBrief();
    expect("startOn" in before).toBe(false);
    expect(before.spawnName).toBeDefined();
    roleHosts({ reviewer: "host-a", worker: OTHER });
    expect(await featureBrief()).toEqual(before);
  });
});

describe("a created role on another host", () => {
  const designer = (actor: Actor = PLANNER) => roleList(store, actor, {}, hostContext()).find(({ role }) => role === "designer")!;

  beforeEach(() => {
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    writeSetting(store, HUMAN, "role_models", { [OTHER]: { designer: { model: "m3", effort: "low" } } });
  });

  test("team_role_list answers with the tmb command that starts it and the main folder, for that role alone", () => {
    roleHosts({ designer: OTHER, worker: OTHER });
    expect(designer().startOn).toEqual({ host: OTHER, argv: [...TMB, "role", "start", "designer", "agent=designer"], command: "'/opt/my tmb' entry role start designer agent=designer", folder: project, instructions: expect.stringMatching(/as further words.*no line break.*A lone - among those words stands for what the command's standard input holds, which is read only then/u) });
    expect(roleList(store, PLANNER, {}, hostContext()).filter((view) => "startOn" in view).map(({ role }) => role)).toEqual(["designer"]);
  });

  test("with a range, its instructions say how to start another pair and where what it is to do goes", () => {
    roleHosts({ designer: OTHER });
    const range = [{ model: "haiku" }, { model: "fable", effort: "high" }];
    writeSetting(store, HUMAN, "role_models", { [OTHER]: { designer: { model: "opus", range } } });
    const { instructions, modelRange } = designer().startOn!;
    expect(modelRange).toEqual({ preferred: { model: "opus" }, minimum: { model: "haiku" }, maximum: { model: "fable", effort: "high" }, between: ["sonnet", "opus"] });
    for (const part of ["append --model <model> and --effort <effort>", "A model between the ends takes any effort", "What the agent is to do goes after this command", "A lone - among those words"]) expect(instructions).toContain(part);
  });

  test("unset, naming the caller's host, or asked by the Human leaves the answer as it was", () => {
    const before = roleList(store, PLANNER, {}, hostContext());
    expect(before.some((view) => "startOn" in view)).toBe(false);
    roleHosts({ designer: "host-a" });
    expect(roleList(store, PLANNER, {}, hostContext())).toEqual(before);
    roleHosts({ designer: OTHER });
    expect("startOn" in designer(HUMAN)).toBe(false);
    expect("startOn" in designer({ kind: "agent", role: "designer", host: OTHER })).toBe(false);
  });
});

describe("what the command runs", () => {
  const plan = (request: RoleStartRequest) => hostStartPlan(store, project, request);
  const refused = (request: RoleStartRequest) => refusal(() => plan(request)).message;

  test("the worker, on its pair on its host, in its task's worktree", () => {
    roleHosts({ worker: OTHER });
    const { id, worktree } = taskStart(store, PLANNER, spec(), context());
    const prompt = `task_id=${id}`;
    expect(plan({ role: "worker", prompt })).toEqual({ host: OTHER, argv: ["run it", "worker", "m1", "low", worktree, prompt], folder: worktree });
  });

  test("the reviewer, told the review picked, in the review worktree feature_brief made", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    await taskClose(store, WORKER, allDone(store, started.id), context());
    roleHosts({ reviewer: OTHER });
    const prompt = `feature=${FEATURE}`;
    expect(refused({ role: "reviewer", prompt })).toContain("open its review first, with feature_brief and review");
    const { worktree } = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
    expect(plan({ role: "reviewer", prompt, review: "deep" })).toEqual({ host: OTHER, argv: ["run it", "reviewer", "m2", "high", worktree!, `${prompt}\n\nReview: deep.`], folder: worktree! });
  });

  test("a created role, in the project folder, told what follows its start line too", () => {
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    roleHosts({ designer: OTHER });
    const prompt = "agent=designer\nDraw the login page.";
    expect(plan({ role: "designer", prompt })).toEqual({ host: OTHER, argv: ["run it", "designer", "-", "-", project, prompt], folder: project });
  });

  test("with role_hosts unset, --host plans the worker, reviewer and a created role on that host and writes no setting", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const workerPrompt = `task_id=${started.id}`;
    const settingsBefore = readSettings(store);
    expect(plan({ role: "worker", prompt: workerPrompt, host: OTHER })).toEqual({ host: OTHER, argv: ["run it", "worker", "m1", "low", started.worktree, workerPrompt], folder: started.worktree });

    commitWork(started.worktree);
    await taskClose(store, WORKER, allDone(store, started.id), context());
    const { worktree } = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
    const reviewPrompt = `feature=${FEATURE}`;
    expect(plan({ role: "reviewer", prompt: reviewPrompt, review: "deep", host: OTHER })).toEqual({ host: OTHER, argv: ["run it", "reviewer", "m2", "high", worktree!, `${reviewPrompt}\n\nReview: deep.`], folder: worktree! });

    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    const createdPrompt = "agent=designer\nDraw the login page.";
    expect(plan({ role: "designer", prompt: createdPrompt, host: OTHER })).toEqual({ host: OTHER, argv: ["run it", "designer", "-", "-", project, createdPrompt], folder: project });
    expect(readSettings(store)).toEqual(settingsBefore);
  });

  test("with role_hosts naming another host, --host wins for that start and leaves role_hosts unchanged", () => {
    roleHosts({ worker: "host-a" });
    const { id, worktree } = taskStart(store, PLANNER, spec(), context());
    const prompt = `task_id=${id}`;
    expect(plan({ role: "worker", prompt, host: OTHER })).toEqual({ host: OTHER, argv: ["run it", "worker", "m1", "low", worktree, prompt], folder: worktree });
    expect(readSettings(store).role_hosts).toEqual({ worker: "host-a" });
  });

  test("--host refuses a host not set up in the project or with no adapter, naming the hosts set up", () => {
    const { id } = taskStart(store, PLANNER, spec(), context());
    const prompt = `task_id=${id}`;
    expect(refused({ role: "worker", prompt, host: "host-gone" })).toContain(`--host: the role worker's host must be a host set up in the project, host-a or host-bare or ${OTHER}, got "host-gone"`);
    expect(refused({ role: "worker", prompt, host: "host-bare" })).toContain('--host: tmb has no adapter for "host-bare"');
  });

  test("nothing, with the reason, for work that takes no start, a line of another role or a role on no other host", async () => {
    const { id, worktree } = taskStart(store, PLANNER, spec(), context());
    const prompt = `task_id=${id}`;
    expect(refused({ role: "worker", prompt })).toContain("role_hosts names no host for the worker, so it starts as the planner's own subagent; pass --host <id> to name one for this start");
    roleHosts({ worker: OTHER, reviewer: OTHER });
    const forms = "A start line is task_id=<id> for a worker, feature=<name> for the reviewer, agent=<role> for a role the project created";
    expect(refused({ role: "reviewer", prompt })).toContain(`the reviewer starts with the line feature=<name>, got ${JSON.stringify(prompt)}. ${forms}`);
    expect(refused({ role: "worker", prompt: `feature=${FEATURE}\nDo it.` })).toContain(`a worker starts with the line task_id=<id>, got "feature=${FEATURE}". ${forms}`);
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    roleHosts({ worker: OTHER, reviewer: OTHER, designer: OTHER });
    expect(refused({ role: "designer", prompt: "agent=designernDraw\nthe login page." })).toContain(`the designer starts with the line agent=designer, got "agent=designernDraw". ${forms}`);
    expect(refused({ role: "worker", prompt: "task_id=01MAB0000000000000000000AB" })).toContain("no task 01MAB0000000000000000000AB");
    expect(refused({ role: "worker", prompt, review: "deep" })).toContain("only the reviewer takes a review");
    expect(refused({ role: "reviewer", prompt: "feature=feat/none" })).toContain("no feature branch feat/none");
    rmSync(worktree, { recursive: true });
    expect(refused({ role: "worker", prompt })).toContain("is gone; reopen the task");
    store.updateTask(PLANNER, id, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "test" } });
    expect(refused({ role: "worker", prompt })).toContain(`task ${id} is failed`);
  });
});

describe("a hosted model named for one start", () => {
  const HOSTED = "host-hosted-start";
  const SERVER = "http://127.0.0.1:11434";
  registerHostModels(HOSTED, { knownModels: ["m1", "m2", "fixed-low"], takesServer: true, efforts: ["low", "high"] });
  registerRoleCommand(HOSTED, (role) => ({ argv: [role.model ?? "-", role.effort ?? "-", role.server ?? "-"] }));
  registerCommandPair(HOSTED, ({ model, effort }) => (model === undefined || model === "session" ? {} : { model, ...(model === "fixed-low" ? { effort: "low" } : effort === undefined ? {} : { effort }) }));

  let prompt: string;
  const pairOf = (worker?: { model: string; effort?: string; server?: string }) => writeSetting(store, HUMAN, "role_models", { [HOSTED]: worker === undefined ? {} : { worker } });
  const start = (request: Partial<RoleStartRequest>, session?: LocalSession) => {
    const { argv, local, asked } = hostStartPlan(store, project, { role: "worker", prompt, host: HOSTED, ...request }, session);
    return { argv, ...(local === undefined ? {} : { local }), ...(asked === undefined ? {} : { asked }) };
  };
  const refused = (request: Partial<RoleStartRequest>, session?: LocalSession) => refusal(() => start(request, session)).message;

  beforeEach(() => {
    writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", [HOSTED]: "planner" });
    prompt = `task_id=${taskStart(store, PLANNER, spec(), context()).id}`;
  });

  test("either option alone keeps the other half of the stored pair, and no setting changes", () => {
    pairOf({ model: "m1", effort: "low" });
    expect(start({})).toEqual({ argv: ["m1", "low", "-"] });
    expect(start({ model: " m2 ", effort: "high" })).toEqual({ argv: ["m2", "high", "-"], asked: { model: "m2", effort: "high" } });
    expect(start({ model: "m2" })).toEqual({ argv: ["m2", "low", "-"], asked: { model: "m2", effort: "low" } });
    expect(start({ effort: "high" })).toEqual({ argv: ["m1", "high", "-"], asked: { effort: "high" } });
    expect(readSettings(store).role_models).toEqual({ [HOSTED]: { worker: { model: "m1", effort: "low" } } });
    pairOf({ model: "m1", effort: "high" });
    expect(start({ model: "fixed-low" }).asked).toEqual({ model: "fixed-low", effort: "low" });
    pairOf({ model: "m1" });
    expect(start({ model: "m2" })).toEqual({ argv: ["m2", "-", "-"], asked: { model: "m2" } });
  });

  test("a stored local pair is replaced whole by a model, and kept with the new effort by an effort alone", () => {
    pairOf({ model: "qwen3:8b", effort: "low", server: SERVER });
    expect(start({ model: "m2" })).toEqual({ argv: ["m2", "-", "-"], asked: { model: "m2" } });
    expect(start({ effort: "high" })).toEqual({ argv: ["qwen3:8b", "high", SERVER], local: { model: "qwen3:8b", effort: "high", server: SERVER } });
  });

  test("refuses a blank, the session word, a model the host does not know and an effort it does not take", () => {
    pairOf({ model: "m1", effort: "low" });
    expect(refused({ model: " " })).toContain("--model must be a non-empty model name");
    expect(refused({ effort: "" })).toContain("--effort must be a non-empty effort");
    expect(refused({ model: "Session" })).toContain("--model names a model, not session");
    expect(refused({ model: "m9" })).toContain(`${HOSTED} does not know the model "m9"; it knows m1, m2, fixed-low`);
    expect(refused({ effort: "max" })).toContain(`${HOSTED} does not take the effort "max"; it takes low, high`);
    expect(refused({ model: "fixed-low", effort: "high" })).toContain('at the effort "high"; it would run at "low"');
    pairOf({ model: "session" });
    expect(refused({ effort: "high" })).toContain("the worker names no model on host-hosted-start, so it takes no effort there; name one with --model");
  });

  test("in a local planner session a hosted model is refused, and an effort alone keeps the session's server and model", () => {
    const session: LocalSession = { server: SERVER, model: "gpt-oss:20b", effort: "low" };
    expect(refused({ model: "m1" }, session)).toContain("runs on that session's server; pass --server <url> with it");
    expect(start({ effort: "high" }, session)).toEqual({ argv: ["gpt-oss:20b", "high", SERVER], local: { ...session, effort: "high" } });
  });
});

describe("a role on the user's own API key", () => {
  const PAID = "host-paid-start";
  const ON_PAID = { kind: "agent", role: "planner", host: PAID } as const;
  registerHostModels(PAID, { takesApiKey: true, takesServer: true });
  registerCommandPair(PAID, ({ model, effort }) => ({ ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) }));
  registerRoleCommand(PAID, ({ model, effort, server, billing, maxUsd }) => ({ argv: [model ?? "-", effort ?? "-", server ?? "-", billing ?? "-", String(maxUsd)] }));
  const pairOf = (worker: NonNullable<Settings["role_models"]>[string][string]) => writeSetting(store, HUMAN, "role_models", { [PAID]: { worker } });

  beforeEach(() => void writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", [PAID]: "planner" }));

  test("starts by tmb's command on the planner's own host too, and its agent files are written as if it had no pair", () => {
    const withoutPair = subagentRolesOf(store, PAID).find(({ name }) => name === "worker");
    pairOf({ model: "m1", effort: "low", billing: "api" });
    const { id, brief } = taskStart(store, ON_PAID, spec(), hostContext());
    expect(brief.startOn).toMatchObject({ host: PAID, argv: [...TMB, "role", "start", "worker", `task_id=${id}`, "--host", PAID] });
    expect(JSON.stringify(subagentRolesOf(store, PAID).find(({ name }) => name === "worker"))).toBe(JSON.stringify(withoutPair));
  });

  test("runs on its pair up to its limit, else $5; a start's own options win, and a stored server's pair gives way to them", () => {
    const { id } = taskStart(store, ON_PAID, spec(), hostContext());
    const plan = (more: Partial<RoleStartRequest> = {}) => {
      const { argv, api, asked, local } = hostStartPlan(store, project, { role: "worker", prompt: `task_id=${id}`, host: PAID, ...more });
      return { argv, api, asked, local };
    };
    pairOf({ model: "m1", effort: "low", billing: "api", max_usd: 2 });
    expect(plan()).toEqual({ argv: ["m1", "low", "-", "api", "2"], api: { maxUsd: 2 }, asked: { model: "m1", effort: "low" }, local: undefined });
    expect(plan({ model: "m2", maxUsd: 7 })).toEqual({ argv: ["m2", "low", "-", "api", "7"], api: { maxUsd: 7 }, asked: { model: "m2", effort: "low" }, local: undefined });
    expect(plan({ server: "http://127.0.0.1:11434", model: "q" })).toMatchObject({ argv: ["q", "-", "http://127.0.0.1:11434", "-", "undefined"], api: undefined });
    pairOf({ model: "q", server: "http://127.0.0.1:11434" });
    expect(plan({ billing: "api", model: "m1" })).toMatchObject({ argv: ["m1", "-", "-", "api", "5"], api: { maxUsd: 5 }, local: undefined });
    pairOf({ model: "m1" });
    expect(plan()).toMatchObject({ argv: ["m1", "-", "-", "-", "undefined"], api: undefined, asked: undefined });
  });

  test("on OpenRouter runs on its pair there, a start's own options winning, and takes nothing of a pair of another provider", () => {
    const ROUTED = "host-openrouter-start";
    registerHostModels(ROUTED, { takesApiKey: true, takesServer: true });
    registerCommandPair(ROUTED, ({ model, effort }) => ({ ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) }));
    writeSetting(store, HUMAN, "host_roles", { [ROUTED]: "planner" });
    const storePair = (worker: NonNullable<Settings["role_models"]>[string][string]) => writeSetting(store, HUMAN, "role_models", { [ROUTED]: { worker } });
    const onRouted = { ...ON_PAID, host: ROUTED };
    registerRoleCommand(ROUTED, ({ model, effort, provider, servedBy, quantization, maxUsd }) => ({ argv: [model ?? "-", effort ?? "-", provider ?? "-", servedBy ?? "-", quantization ?? "-", String(maxUsd)] }));
    const { id } = taskStart(store, onRouted, spec(), hostContext());
    const request = (more: Partial<RoleStartRequest>) => ({ role: "worker", prompt: `task_id=${id}`, host: ROUTED, ...more });
    const argv = (more: Partial<RoleStartRequest> = {}) => hostStartPlan(store, project, request(more)).argv;
    const why = (more: Partial<RoleStartRequest>, session?: LocalSession) => refusal(() => hostStartPlan(store, project, request(more), session)).message;
    storePair({ model: "z-ai/glm-5", effort: "low", provider: "openrouter", served_by: "coreweave", quantization: "fp8", max_usd: 2 });
    expect(hostStartPlan(store, project, request({}))).toMatchObject({ api: { maxUsd: 2, provider: "openrouter" }, asked: { model: "z-ai/glm-5", effort: "low" } });
    expect(argv()).toEqual(["z-ai/glm-5", "low", "openrouter", "coreweave", "fp8", "2"]);
    expect(argv({ model: "qwen/qwen4", servedBy: "nebius" })).toEqual(["qwen/qwen4", "low", "openrouter", "nebius", "fp8", "2"]);
    expect(taskStart(store, onRouted, { ...spec(), title: "Another" }, hostContext()).brief.startOn?.argv).toContain("start");

    storePair({ model: "m1", effort: "low", billing: "api", max_usd: 3 });
    expect(argv({ provider: "openrouter", model: "z-ai/glm-5" })).toEqual(["z-ai/glm-5", "-", "openrouter", "-", "-", "3"]);
    expect(why({ provider: "openrouter" })).toContain("name one with --model <maker/model>");
    expect(why({ provider: "openrouter", model: "m2" })).toContain("maker/model");
    expect(why({ quantization: "fp8" })).toContain("need --provider openrouter");
    expect(why({ provider: "openrouter", model: "z-ai/glm-5", servedBy: " " })).toContain("--served-by must be a non-empty company");
    expect(why({ provider: "openrouter", model: "z-ai/glm-5" }, { server: "http://127.0.0.1:11434", model: "q" })).toContain("so --provider openrouter does not go with it");
    storePair({ model: "opus", range: [{ model: "haiku" }, { model: "opus" }], billing: "api" });
    expect(why({ provider: "openrouter", model: "z-ai/glm-5" })).toContain("has a range");
  });

  test("is refused at the start alone, and the brief still offers it, when the stored model is another provider's that the API does not serve", () => {
    setHostModelRulesForTest(PAID, {
      takesApiKey: true,
      modelProvider: ({ billing }) => (billing === "api" ? "maker" : "reseller"),
      modelCatalog: ({ billing }) => (billing === "api" ? { provider: "maker", models: [{ id: "m1" }] } : undefined),
    });
    const { id } = taskStart(store, ON_PAID, spec(), hostContext());
    const plan = (more: Partial<RoleStartRequest> = {}) => () => hostStartPlan(store, project, { role: "worker", prompt: `task_id=${id}`, host: PAID, ...more });
    const pairNow = () => hostedPairOf(store, project, project, PAID, { role: "worker", prompt: "", billing: "api" });
    const why = '"own:20b" is on the provider "reseller"';

    pairOf({ model: "own:20b" });
    expect(plan()()).toMatchObject({ argv: ["own:20b", "-", "-", "-", "undefined"] });
    for (const more of [{}, { model: "own:20b" }, { model: " Own:20B " }]) expect(refusal(plan({ billing: "api", ...more })).message).toContain(why);
    expect(pairNow()).toBeUndefined();
    for (const model of ["m1", "another"]) expect(plan({ billing: "api", model })()).toMatchObject({ argv: [model, "-", "-", "api", "5"] });

    pairOf({ model: "own:20b", billing: "api" });
    expect(refusal(plan()).message).toContain(why);
    expect(pairNow()).toBeUndefined();
    expect(taskStart(store, ON_PAID, spec(), hostContext()).brief.startOn).toMatchObject({ host: PAID });
    expect(taskBrief(store, ON_PAID, { id }, hostContext()).startOn).toMatchObject({ host: PAID });

    pairOf({ model: "m1", billing: "api" });
    expect(taskBrief(store, ON_PAID, { id }, hostContext()).startOn).toMatchObject({ host: PAID });
    expect(pairNow()).toEqual({ model: "m1" });
  });

  test("refuses an explicit API start when the settings cannot be read", () => {
    const { id } = taskStart(store, ON_PAID, spec(), hostContext());
    writeFileSync(configFilePath(store.folder), "not = [toml");
    expect(() => hostStartPlan(store, project, { role: "worker", prompt: `task_id=${id}`, host: PAID, billing: "api" }))
      .toThrow(/does not parse as TOML/);
    expect(store.listTaskRuns(id)).toEqual([]);
  });

  test("a local planner's session refuses it, and its roles run on the session's server whatever the pair's billing", () => {
    const { id } = taskStart(store, ON_PAID, spec(), hostContext());
    const session: LocalSession = { server: "http://127.0.0.1:11434", model: "q" };
    const request = { role: "worker", prompt: `task_id=${id}`, host: PAID };
    expect(refusal(() => hostStartPlan(store, project, { ...request, billing: "api" }, session)).message).toContain("runs on that session's server");
    pairOf({ model: "m1", billing: "api" });
    expect(hostStartPlan(store, project, request, session)).toMatchObject({ local: session, argv: ["q", "-", session.server, "-", "undefined"] });
    expect(hostStartPlan(store, project, request, session).api).toBeUndefined();
    const flags = (host: string) => ["--host", host, "--server", session.server, "--model", session.model];
    expect(taskStart(store, ON_PAID, spec(), { ...hostContext(), localSession: session }).brief.startOn?.argv.slice(-6)).toEqual(flags(PAID));
    writeSetting(store, HUMAN, "host_roles", { [OTHER]: "planner", [PAID]: "planner" });
    writeSetting(store, HUMAN, "role_hosts", { worker: PAID });
    expect(taskStart(store, { ...ON_PAID, host: OTHER }, spec(), { ...hostContext(), localSession: session }).brief.startOn?.argv.slice(-6)).toEqual(flags(OTHER));
  });

  test("a local planner can start an API role with a range through the brief or directly", () => {
    const { id } = taskStart(store, ON_PAID, spec(), hostContext());
    const session: LocalSession = { server: "http://127.0.0.1:11434", model: "q" };
    const request = { role: "worker", prompt: `task_id=${id}`, host: PAID };
    const pair = { model: "m1", effort: "low" };
    pairOf({ ...pair, range: [pair, pair], billing: "api", max_usd: 2.5 });
    const { id: fromBrief, brief } = taskStart(store, ON_PAID, spec(), { ...hostContext(), localSession: session });
    expect(brief.startOn).toMatchObject({ host: PAID, argv: [...TMB, "role", "start", "worker", `task_id=${fromBrief}`, "--host", PAID] });
    expect(hostStartPlan(store, project, request, session)).toMatchObject({ api: { maxUsd: 2.5 }, argv: ["m1", "low", "-", "api", "2.5"] });
    expect(refusal(() => hostStartPlan(store, project, { ...request, maxUsd: 10 }, session)).message).toContain("cannot raise the role's spending limit");

    writeSetting(store, HUMAN, "role_hosts", { worker: PAID });
    const { id: acrossHosts, brief: crossHostBrief } = taskStart(store, PLANNER, spec(), { ...hostContext(), localSession: session });
    expect(crossHostBrief.startOn).toMatchObject({ host: PAID, argv: [...TMB, "role", "start", "worker", `task_id=${acrossHosts}`, "--host", PAID] });
    expect(hostStartPlan(store, project, { role: "worker", prompt: `task_id=${acrossHosts}` }, session))
      .toMatchObject({ host: PAID, api: { maxUsd: 2.5 }, argv: ["m1", "low", "-", "api", "2.5"] });
  });
});

describe("a role on a local model server", () => {
  const LOCAL = "host-local-start";
  const SERVER = "http://127.0.0.1:11434";
  const LOCAL_PLANNER = { kind: "agent", role: "planner", host: LOCAL } as const;
  const plan = (request: RoleStartRequest) => hostStartPlan(store, project, request);
  const refused = (request: RoleStartRequest) => refusal(() => plan(request)).message;

  registerHostModels(LOCAL, { knownModels: ["known-1"], takesServer: true });
  registerRoleCommand(LOCAL, (role, prompt, folder) => ({
    argv: ["run-local", role.name, role.model ?? "-", role.effort ?? "-", role.server ?? "-", folder, prompt],
  }));

  beforeEach(() => {
    writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", [OTHER]: "planner", [LOCAL]: "planner" });
  });

  test("the brief of a role whose pair on the planner's own host has a server carries the tmb command with --host", async () => {
    writeSetting(store, HUMAN, "role_models", {
      [LOCAL]: {
        worker: { model: "qwen3:8b", effort: "low", server: SERVER },
        reviewer: { model: "qwen3:14b", server: SERVER },
      },
    });
    const started = taskStart(store, LOCAL_PLANNER, spec(), hostContext());
    const line = `task_id=${started.id}`;
    expect(started.brief.startOn).toEqual({
      host: LOCAL,
      argv: [...TMB, "role", "start", "worker", line, "--host", LOCAL],
      command: `'/opt/my tmb' entry role start worker ${line} --host ${LOCAL}`,
      folder: started.worktree,
    });
    expect("spawnName" in started.brief).toBe(false);
    // The worker on that host reading its own brief gets no command to start itself.
    expect("startOn" in taskBrief(store, { kind: "agent", role: "worker", host: LOCAL }, { id: started.id }, hostContext())).toBe(false);

    commitWork(started.worktree);
    await taskClose(store, { kind: "agent", role: "worker", host: LOCAL }, allDone(store, started.id), context());
    const reviewBrief = (await OPERATIONS.feature_brief.run(store, LOCAL_PLANNER, { feature: FEATURE }, hostContext())) as FeatureBrief;
    expect(reviewBrief.startOn).toEqual({
      host: LOCAL,
      argv: [...TMB, "role", "start", "reviewer", `feature=${FEATURE}`, "--review", "standard", "--host", LOCAL],
      command: `'/opt/my tmb' entry role start reviewer feature=${FEATURE} --review standard --host ${LOCAL}`,
      folder: reviewBrief.worktree!,
    });
  });

  test("hostStartPlan uses the setting's server pair, or options which win for that start and write no setting", () => {
    writeSetting(store, HUMAN, "role_models", {
      [LOCAL]: { worker: { model: "qwen3:8b", effort: "low", server: SERVER } },
    });
    const { id, worktree } = taskStart(store, LOCAL_PLANNER, spec(), context());
    const prompt = `task_id=${id}`;

    expect(plan({ role: "worker", prompt, host: LOCAL })).toEqual({
      host: LOCAL,
      argv: ["run-local", "worker", "qwen3:8b", "low", SERVER, worktree, prompt],
      folder: worktree,
      local: { server: SERVER, model: "qwen3:8b", effort: "low" },
    });

    // Options win over the setting and write nothing; without --effort, no effort is carried from the setting or header.
    const override = "http://127.0.0.1:8080";
    expect(plan({ role: "worker", prompt, host: LOCAL, server: `${override}/`, model: "llama3:8b" })).toEqual({
      host: LOCAL,
      argv: ["run-local", "worker", "llama3:8b", "-", override, worktree, prompt],
      folder: worktree,
      local: { server: override, model: "llama3:8b" },
    });
    expect(plan({ role: "worker", prompt, host: LOCAL, server: override, model: "llama3:8b", effort: "high" })).toEqual({
      host: LOCAL,
      argv: ["run-local", "worker", "llama3:8b", "high", override, worktree, prompt],
      folder: worktree,
      local: { server: override, model: "llama3:8b", effort: "high" },
    });
    expect(readSettings(store).role_models).toEqual({
      [LOCAL]: { worker: { model: "qwen3:8b", effort: "low", server: SERVER } },
    });
  });

  test("refuses incomplete options, bad server URL, session model, or a host that takes no server", () => {
    const { id } = taskStart(store, LOCAL_PLANNER, spec(), context());
    const prompt = `task_id=${id}`;
    expect(refused({ role: "worker", prompt, host: LOCAL, server: SERVER })).toContain("--server <url> and --model <name> must be given together");
    expect(refused({ role: "worker", prompt, host: LOCAL, server: SERVER, effort: "low" })).toContain("--effort needs --server <url> and --model <name>");
    expect(refused({ role: "worker", prompt, host: LOCAL, server: "ftp://127.0.0.1:11434", model: "qwen3:8b" })).toContain("must be an http or https address");
    expect(refused({ role: "worker", prompt, host: LOCAL, server: SERVER, model: "session" })).toContain("cannot be used with the session model");
    expect(refused({ role: "worker", prompt, host: OTHER, server: SERVER, model: "qwen3:8b" })).toContain(`${OTHER} takes no local server`);
  });

  describe("in a local planner session", () => {
    const SESSION: LocalSession = { server: SERVER, model: "gpt-oss:20b", effort: "medium" };
    const localContext = () => ({ ...hostContext(), localSession: SESSION });

    registerInteractiveCommand(LOCAL, (role, prompt, folder) => ({
      argv: ["run-interactive", role.name, role.model ?? "-", role.effort ?? "-", role.server ?? "-", folder, prompt],
    }));

    test("task_start, task_brief, feature_brief and team_role_list give startOn on the session's host with server, model and effort even when role_hosts names another host", async () => {
      roleCreate(store, LOCAL_PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
      roleHosts({ worker: OTHER, reviewer: OTHER, designer: OTHER });

      const started = taskStart(store, LOCAL_PLANNER, spec(), localContext());
      const workerLine = `task_id=${started.id}`;
      const expectedWorker = {
        host: LOCAL,
        argv: [...TMB, "role", "start", "worker", workerLine, "--host", LOCAL, "--server", SERVER, "--model", "gpt-oss:20b", "--effort", "medium"],
        command: `'/opt/my tmb' entry role start worker ${workerLine} --host ${LOCAL} --server ${SERVER} --model gpt-oss:20b --effort medium`,
        folder: started.worktree,
      };
      expect(started.brief.startOn).toEqual(expectedWorker);
      expect(taskBrief(store, LOCAL_PLANNER, { id: started.id }, localContext()).startOn).toEqual(expectedWorker);
      // Worker reading its own brief gets no startOn.
      expect("startOn" in taskBrief(store, { kind: "agent", role: "worker", host: LOCAL }, { id: started.id }, localContext())).toBe(false);

      commitWork(started.worktree);
      await taskClose(store, { kind: "agent", role: "worker", host: LOCAL }, allDone(store, started.id), context());
      const reviewBrief = (await OPERATIONS.feature_brief.run(store, LOCAL_PLANNER, { feature: FEATURE }, localContext())) as FeatureBrief;
      expect(reviewBrief.startOn).toEqual({
        host: LOCAL,
        argv: [...TMB, "role", "start", "reviewer", `feature=${FEATURE}`, "--review", "standard", "--host", LOCAL, "--server", SERVER, "--model", "gpt-oss:20b", "--effort", "medium"],
        command: `'/opt/my tmb' entry role start reviewer feature=${FEATURE} --review standard --host ${LOCAL} --server ${SERVER} --model gpt-oss:20b --effort medium`,
        folder: reviewBrief.worktree!,
      });

      const designer = roleList(store, LOCAL_PLANNER, {}, localContext()).find(({ role }) => role === "designer")!;
      expect(designer.startOn).toMatchObject({
        host: LOCAL,
        argv: [...TMB, "role", "start", "designer", "agent=designer", "--host", LOCAL, "--server", SERVER, "--model", "gpt-oss:20b", "--effort", "medium"],
        folder: project,
      });

      // A role whose pair in role_models on that host names a server uses that pair instead.
      const altServer = "http://127.0.0.1:8080";
      writeSetting(store, HUMAN, "role_models", { [LOCAL]: { worker: { model: "qwen3:14b", effort: "low", server: altServer } } });
      expect(taskBrief(store, LOCAL_PLANNER, { id: started.id }, localContext()).startOn).toBeUndefined(); // closed task
      const second = taskStart(store, LOCAL_PLANNER, spec(), localContext());
      expect(second.brief.startOn?.argv).toEqual([
        ...TMB, "role", "start", "worker", `task_id=${second.id}`, "--host", LOCAL, "--server", altServer, "--model", "qwen3:14b", "--effort", "low",
      ]);

      // Without localSession, role_hosts applies as before.
      expect(taskBrief(store, LOCAL_PLANNER, { id: second.id }, hostContext()).startOn).toEqual({
        host: OTHER,
        argv: [...TMB, "role", "start", "worker", `task_id=${second.id}`],
        command: `'/opt/my tmb' entry role start worker task_id=${second.id}`,
        folder: second.worktree,
      });
    });

    test("hostStartPlan and startOn share localSessionPair: a role_models pair naming another server wins over localSession, and a hosted pair falls back to localSession", () => {
      const altServer = "http://127.0.0.1:8080";
      expect(localSessionPair({ [LOCAL]: { worker: { model: "qwen3:14b", effort: "low", server: altServer } } }, LOCAL, "worker", SESSION)).toEqual({
        server: altServer,
        model: "qwen3:14b",
        effort: "low",
      });
      expect(localSessionPair({ [LOCAL]: { worker: { model: "known-1", effort: "high" } } }, LOCAL, "worker", SESSION)).toEqual(SESSION);

      writeSetting(store, HUMAN, "role_models", {
        [LOCAL]: {
          worker: { model: "qwen3:14b", effort: "low", server: altServer },
          reviewer: { model: "known-1", effort: "high" },
        },
      });
      const started = taskStart(store, LOCAL_PLANNER, spec(), localContext());
      const prompt = `task_id=${started.id}`;
      // Both startOn and a typed hostStartPlan with no --server pick the role_models local pair.
      expect(started.brief.startOn?.argv).toEqual([
        ...TMB, "role", "start", "worker", prompt, "--host", LOCAL, "--server", altServer, "--model", "qwen3:14b", "--effort", "low",
      ]);
      expect(hostStartPlan(store, project, { role: "worker", prompt, host: LOCAL }, SESSION)).toEqual({
        host: LOCAL,
        argv: ["run-local", "worker", "qwen3:14b", "low", altServer, started.worktree, prompt],
        folder: started.worktree,
        local: { server: altServer, model: "qwen3:14b", effort: "low" },
      });

      // Explicit --server/--model still wins over both role_models and localSession.
      const explicitServer = "http://127.0.0.1:9090";
      expect(hostStartPlan(store, project, { role: "worker", prompt, host: LOCAL, server: explicitServer, model: "llama3:8b" }, SESSION)).toEqual({
        host: LOCAL,
        argv: ["run-local", "worker", "llama3:8b", "-", explicitServer, started.worktree, prompt],
        folder: started.worktree,
        local: { server: explicitServer, model: "llama3:8b" },
      });

      // A hosted role_models pair (no server) falls back to localSession in both startOn and hostStartPlan.
      commitWork(started.worktree);
      return (async () => {
        await taskClose(store, { kind: "agent", role: "worker", host: LOCAL }, allDone(store, started.id), context());
        const reviewBrief = (await OPERATIONS.feature_brief.run(store, LOCAL_PLANNER, { feature: FEATURE }, localContext())) as FeatureBrief;
        expect(reviewBrief.startOn?.argv).toEqual([
          ...TMB, "role", "start", "reviewer", `feature=${FEATURE}`, "--review", "standard", "--host", LOCAL, "--server", SERVER, "--model", "gpt-oss:20b", "--effort", "medium",
        ]);
        expect(hostStartPlan(store, project, { role: "reviewer", prompt: `feature=${FEATURE}`, review: "standard", host: LOCAL }, SESSION)).toEqual({
          host: LOCAL,
          argv: ["run-local", "reviewer", "gpt-oss:20b", "medium", SERVER, reviewBrief.worktree!, `feature=${FEATURE}\n\nReview: standard.`],
          folder: reviewBrief.worktree!,
          local: SESSION,
        });
      })();
    });

    test("hostStartPlan uses localSession when no --server is given, and plans interactive planner starts", () => {
      const { id, worktree } = taskStart(store, LOCAL_PLANNER, spec(), context());
      const prompt = `task_id=${id}`;
      expect(hostStartPlan(store, project, { role: "worker", prompt, host: LOCAL }, SESSION)).toEqual({
        host: LOCAL,
        argv: ["run-local", "worker", "gpt-oss:20b", "medium", SERVER, worktree, prompt],
        folder: worktree,
        local: SESSION,
      });

      expect(hostStartPlan(store, project, { role: "planner", prompt: "hello", host: LOCAL, server: SERVER, model: "gpt-oss:20b", effort: "high" })).toEqual({
        host: LOCAL,
        argv: ["run-interactive", "planner", "gpt-oss:20b", "high", SERVER, project, "hello"],
        folder: project,
        local: { server: SERVER, model: "gpt-oss:20b", effort: "high" },
        interactive: true,
      });

      // Missing options, --review, and a host without interactiveCommand are refused.
      expect(refused({ role: "planner", prompt: "" })).toContain("--host");
      expect(refused({ role: "planner", prompt: "", host: LOCAL })).toContain("--server");
      expect(refused({ role: "planner", prompt: "", host: LOCAL, server: SERVER, model: "gpt-oss:20b", review: "standard" })).toContain("only the reviewer takes a review");
      expect(refused({ role: "planner", prompt: "", host: OTHER, server: SERVER, model: "gpt-oss:20b" })).toContain("takes no local server");
    });

    test("refuses a local planner on a host set up as the project's reviewer, while a non-reviewer host and a reviewer start on the reviewer host still plan", async () => {
      const LOCAL_TWO = "host-local-two";
      registerHostModels(LOCAL_TWO, { knownModels: ["known-2"], takesServer: true });
      registerRoleCommand(LOCAL_TWO, (role, prompt, folder) => ({
        argv: ["run-local-2", role.name, role.model ?? "-", role.effort ?? "-", role.server ?? "-", folder, prompt],
      }));
      registerInteractiveCommand(LOCAL_TWO, (role, prompt, folder) => ({
        argv: ["run-interactive-2", role.name, role.model ?? "-", role.effort ?? "-", role.server ?? "-", folder, prompt],
      }));

      writeSetting(store, HUMAN, "host_roles", { [LOCAL]: "reviewer", [LOCAL_TWO]: "planner" });

      const message = refused({ role: "planner", prompt: "", host: LOCAL, server: SERVER, model: "gpt-oss:20b" });
      expect(message).toBe(`${LOCAL} is set up as this project's reviewer, so it cannot start the planner; start the planner on another host`);

      // Starting the planner on a host that is not the reviewer still works.
      expect(hostStartPlan(store, project, { role: "planner", prompt: "hi", host: LOCAL_TWO, server: SERVER, model: "gpt-oss:20b" })).toEqual({
        host: LOCAL_TWO,
        argv: ["run-interactive-2", "planner", "gpt-oss:20b", "-", SERVER, project, "hi"],
        folder: project,
        local: { server: SERVER, model: "gpt-oss:20b" },
        interactive: true,
      });

      // Starting the reviewer on the reviewer host still works.
      const started = taskStart(store, { kind: "agent", role: "planner", host: LOCAL_TWO }, spec(), context());
      commitWork(started.worktree);
      await taskClose(store, { kind: "agent", role: "worker", host: LOCAL_TWO }, allDone(store, started.id), context());
      const reviewBrief = (await OPERATIONS.feature_brief.run(store, { kind: "agent", role: "planner", host: LOCAL_TWO }, { feature: FEATURE }, context())) as FeatureBrief;
      expect(hostStartPlan(store, project, { role: "reviewer", prompt: `feature=${FEATURE}`, review: "standard", host: LOCAL })).toMatchObject({
        host: LOCAL,
        folder: reviewBrief.worktree!,
      });
    });
  });
});

test("balancing defers even same-host starts to dispatch and disabling ignores cross-host preferences", () => {
  roleHosts({ worker: OTHER });
  writeSetting(store, HUMAN, "quota_balancer", { enabled: true });
  const { id, brief } = taskStart(store, PLANNER, spec(), hostContext());
  expect(brief.startOn?.argv).toEqual([...TMB, "role", "start", "worker", `task_id=${id}`]);
  expect(brief.spawnName).toBeUndefined();
  writeSetting(store, HUMAN, "quota_balancer", { enabled: false });
  expect(taskBrief(store, PLANNER, { id }, hostContext()).startOn).toBeUndefined();
  expect(readSettings(store).role_hosts?.worker).toBe(OTHER);
});

describe("a pair the billing policy refuses", () => {
  const OWN = "host-policy-own";
  const SECOND = "host-policy-second";
  const ON_OWN = { kind: "agent", role: "planner", host: OWN } as const;
  type Pair = NonNullable<Settings["role_models"]>[string][string];
  const SUBSCRIPTION: Pair = { model: "m1", effort: "low" };
  const API: Pair = { ...SUBSCRIPTION, billing: "api" };
  const REFUSED: [kind: string, pair: Pair, reason: string][] = [
    ["billed by API", API, "is billed by API"],
    ["on a local server", { model: "q", server: "http://127.0.0.1:11434" }, "runs on a local server"],
    ["on a paid provider", { model: "z-ai/glm-5", provider: "openrouter" }, "runs on the paid provider openrouter"],
  ];
  for (const host of [OWN, SECOND]) {
    registerHostModels(host, { takesApiKey: true, takesServer: true });
    registerSubscriptionHost(host);
    registerRoleCommand(host, () => ({ argv: ["unused"] }));
  }
  const policy = (value: NonNullable<Settings["quota_balancer"]>) => writeSetting(store, HUMAN, "quota_balancer", value);
  const pairs = (own?: Pair, second?: Pair) => writeSetting(store, HUMAN, "role_models", Object.fromEntries(
    Object.entries({ [OWN]: own, [SECOND]: second }).flatMap(([host, pair]) => (pair === undefined ? [] : [[host, { worker: pair, reviewer: pair }]])),
  ));
  /** The worker's brief and the reviewer's, each of work that is ready for a start. */
  async function briefs() {
    const landed = taskStart(store, ON_OWN, spec(), context());
    commitWork(landed.worktree);
    await taskClose(store, WORKER, allDone(store, landed.id), context());
    const { id } = taskStart(store, ON_OWN, spec(), context());
    return async () => [
      taskBrief(store, ON_OWN, { id }, hostContext()),
      (await OPERATIONS.feature_brief.run(store, ON_OWN, { feature: FEATURE }, hostContext())) as FeatureBrief,
    ] as const;
  }

  beforeEach(() => {
    pairs();
    writeSetting(store, HUMAN, "host_roles", { [OWN]: "planner", [SECOND]: "planner" });
  });

  test.each(REFUSED)("%s gives no start with balancing off, and says why and what the choices are", async (_kind, pair, reason) => {
    const read = await briefs();
    pairs(pair, SUBSCRIPTION);
    for (const value of [{ enabled: false }, { enabled: false, limits: { [OWN]: { weekly: 80 } } }]) {
      policy(value);
      for (const brief of await read()) {
        for (const key of ["startOn", "spawnName", "spawnNameHelp"]) expect(key in brief).toBe(false);
        for (const part of [OWN, reason, "quota_balancer", "role_models", "remove quota_balancer", "its limits", "Ask the user"]) expect(brief.startRefused).toContain(part);
        expect(brief.startRefused).not.toContain(SECOND);
        expect(brief.startRefused).not.toMatch(/sign-in|refresh/u);
      }
    }
  });

  test.each(REFUSED)("%s keeps the automatic start with balancing on until every host is ruled out", async (_kind, pair, reason) => {
    const read = await briefs();
    policy({ enabled: true });
    for (const second of [SUBSCRIPTION, undefined]) {
      pairs(pair, second);
      for (const brief of await read()) {
        expect(brief.startOn?.host).toBe("auto");
        expect("startRefused" in brief).toBe(false);
      }
    }
    pairs(pair, API);
    for (const brief of await read()) {
      expect("startOn" in brief).toBe(false);
      for (const part of [`${OWN}: `, reason, `${SECOND}: `, "is billed by API"]) expect(brief.startRefused).toContain(part);
    }
  });

  test("leaves a subscription pair, no pair and a pair with a range as they were, and an unset policy starts every pair", async () => {
    const read = await briefs();
    policy({ enabled: false });
    for (const pair of [SUBSCRIPTION, undefined]) {
      pairs(pair);
      for (const brief of await read()) {
        expect("startRefused" in brief).toBe(false);
        expect(brief.spawnName).toBeDefined();
      }
    }
    pairs({ model: "sonnet", range: [{ model: "haiku" }, { model: "opus" }] });
    for (const brief of await read()) expect(brief.startOn?.host).toBe(OWN);
    unsetSetting(store, HUMAN, "quota_balancer");
    for (const [, pair] of REFUSED) {
      pairs(pair);
      for (const brief of await read()) {
        expect(brief.startOn?.host).toBe(OWN);
        expect("startRefused" in brief).toBe(false);
      }
    }
  });

  const IN_RANGE: Pair = { model: "sonnet", range: [{ model: "haiku" }, { model: "opus" }] };
  const expectRefused = (view: { startRefused?: string }, ...parts: string[]) => {
    expect("startOn" in view || "spawnName" in view).toBe(false);
    for (const part of [...parts, "quota_balancer", "Ask the user"]) expect(view.startRefused).toContain(part);
  };

  test("a pair with a range that the API bills is refused like one without", async () => {
    const read = await briefs();
    pairs({ ...IN_RANGE, billing: "api" }, { ...IN_RANGE, billing: "api" });
    for (const enabled of [false, true]) {
      policy({ enabled });
      for (const brief of await read()) expectRefused(brief, `${OWN}: `, "is billed by API");
    }
    pairs({ ...IN_RANGE, billing: "api" }, IN_RANGE);
    for (const brief of await read()) expect(brief.startOn?.host).toBe("auto");
  });

  test("a created role's listing says why it gives no start, on the one host the role may run on", () => {
    roleCreate(store, ON_OWN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    const designer = (localSession?: LocalSession) => roleList(store, ON_OWN, {}, { ...hostContext(), ...(localSession === undefined ? {} : { localSession }) }).find(({ role }) => role === "designer")!;
    const stored = (own: Pair, second: Pair) => writeSetting(store, HUMAN, "role_models", { [OWN]: { designer: own }, [SECOND]: { designer: second } });
    for (const value of [{ enabled: false }, { enabled: true }, { enabled: false, limits: { [OWN]: { weekly: 80 } } }]) {
      policy(value);
      roleHosts({});
      for (const pair of [API, { ...IN_RANGE, billing: "api" } as Pair]) {
        stored(pair, SUBSCRIPTION);
        expectRefused(designer(), `${OWN}: the designer is billed by API`);
      }
      stored(IN_RANGE, API);
      expect(designer().startOn?.host).toBe(OWN);
      roleHosts({ designer: SECOND });
      expectRefused(designer(), `${SECOND}: the designer is billed by API`);
      stored(API, SUBSCRIPTION);
      expect(designer().startOn?.host).toBe(SECOND);
      expect("startRefused" in designer()).toBe(false);
    }
    unsetSetting(store, HUMAN, "quota_balancer");
    stored(API, API);
    expect(designer().startOn?.host).toBe(SECOND);
  });

  test("in a local planner session, a pair with no range is refused for the session's server", async () => {
    const localSession: LocalSession = { server: "http://127.0.0.1:11434", model: "q" };
    const { id } = taskStart(store, ON_OWN, spec(), context());
    const read = () => taskBrief(store, ON_OWN, { id }, { ...hostContext(), localSession });
    for (const value of [{ enabled: false }, { enabled: true }, { enabled: false, limits: { [OWN]: { weekly: 80 } } }]) {
      policy(value);
      for (const pair of [undefined, SUBSCRIPTION, API]) {
        pairs(pair, pair);
        expectRefused(read(), `${OWN}: the worker runs on this planner session's local server`, "range");
      }
      pairs(IN_RANGE);
      expect(read().startOn?.host).toBe(value.enabled ? "auto" : OWN);
    }
    unsetSetting(store, HUMAN, "quota_balancer");
    pairs();
    expect(read().startOn?.argv).toContain(localSession.server);
  });

  test("a conversation that an API key paid for does not go on, and says so in the same words", () => {
    registerResume(OWN, { holds: () => true, command: () => ({ argv: ["unused"] }) });
    const { id: taskId } = taskStart(store, ON_OWN, spec(), context());
    const session = store.openSession({ host: OWN, hostSessionId: "conversation", role: "worker", launchFolder: "." });
    const actor = { kind: "agent", role: "worker", host: OWN, session } as const;
    const runId = store.appendRun(actor, { role: "worker", host: OWN, taskId, billing: "api" });
    store.bindRunAgent(actor, runId, "conversation", `start-${runId}`, { billing: "api", maxUsd: 5 });
    const { id } = store.questions.ask(actor, { runId, question: "Which screen?" });
    store.endRun(actor, runId, { outcome: "stopped", stopCause: "input_required" });
    store.questions.answer(ON_OWN, id, "Home", "planner");
    const resume = () => continueStartPlan(store, project, { role: "worker", resume: id });
    expect(resume()).toMatchObject({ host: OWN, api: { maxUsd: 5 } });
    policy({ enabled: false });
    const { message } = refusal(resume);
    for (const part of ["is billed by API", "quota_balancer", "role_models", "its limits"]) expect(message).toContain(part);
    expect(message).not.toMatch(/sign-in|refresh/u);
  });

  test("the worker and the reviewer read their own briefs with neither", async () => {
    const read = await briefs();
    pairs(API);
    policy({ enabled: false });
    const [{ id }] = await read();
    const own = taskBrief(store, { ...ON_OWN, role: "worker" }, { id }, hostContext());
    expect("startOn" in own || "startRefused" in own).toBe(false);
  });
});
