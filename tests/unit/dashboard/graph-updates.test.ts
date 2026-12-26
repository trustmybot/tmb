// Updates of areas and concepts started from the Code Graph page: POST /api/graph/update runs `tmb index --json`
// for one repo, POST /api/graph/update/stop ends it by its command's own stop, and GET /api/graph/updates
// answers each repo's step, run and end as the command's lines tell them. No child process runs here.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { REASON_LINES, type UpdateRunner, updateCommand } from "../../../src/dashboard/graph/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { graphDashboard, SELF } from "./graph-dashboard.ts";

setDefaultTimeout(30_000);

let workspace: TestRecord;
let oneRepo: TestRecord;

beforeAll(() => {
  workspace = openRecord();
  for (const repo of ["shop", "api"]) gitRepo(path.join(workspace.dir, repo), { "src/a.ts": "export const a = 1;\n" });
  workspace.set("repos", { shop: { base_branch: "main" }, api: { base_branch: "main" } });
  oneRepo = openRecord();
  gitRepo(oneRepo.dir, { "src/a.ts": "export const a = 1;\n" });
});

afterAll(() => {
  workspace.close();
  oneRepo.close();
});

const NO_NAMES = { areas: [], concepts: [] };
const OUTCOME = { state: "done", runId: "RUN1", nothingOutOfDate: false, renewed: 2, removed: 1, left: 1, leftNames: { areas: ["billing"], concepts: [] }, removedUnasked: { areas: [], concepts: ["Paging"] }, failedStep: null, reason: null };
const WITHOUT_OUTCOME = { nothingOutOfDate: false, renewed: 0, removed: 0, left: 0, leftNames: NO_NAMES, removedUnasked: NO_NAMES };

type Call = { command: readonly string[]; cwd: string; say: (line: unknown) => void; end: (exitCode: number, stderr?: string) => Promise<void>; fail: (error: Error) => Promise<void>; stops: number };

/** The dashboard over `record`, whose update commands the test tells what to print and when to end. */
function dashboard(record: TestRecord) {
  const calls: Call[] = [];
  const runner: UpdateRunner = (command, cwd, onLine) => {
    const { promise, resolve, reject } = Promise.withResolvers<{ exitCode: number; stderr: string }>();
    const call: Call = {
      command,
      cwd,
      say: (line) => onLine(typeof line === "string" ? line : JSON.stringify(line)),
      end: async (exitCode, stderr = "") => (resolve({ exitCode, stderr }), Bun.sleep(0)),
      fail: async (error) => (reject(error), Bun.sleep(0)),
      stops: 0,
    };
    calls.push(call);
    return { stop: () => void call.stops++, ended: promise };
  };
  const { get, postTo, updates } = graphDashboard(record, () => Promise.reject(new Error("no build here")), undefined, runner);
  const start = (body: unknown, token?: string) => postTo("/api/graph/update", body, token);
  const stop = (body: unknown, token?: string) => postTo("/api/graph/update/stop", body, token);
  const list = async () => ((await (await get("/api/graph/updates")).json()) as { updates: any[] }).updates;
  const of = async (repo: string | null) => (await list()).find((u) => u.repo === repo);
  return { calls, start, stop, list, of, updates };
}

const messageOf = async (answer: Response) => ((await answer.json()) as { message: string }).message;

describe("starting an update", () => {
  test("runs tmb index in the project folder: for the repo by name in a workspace, for none in a project of one repo", async () => {
    const many = dashboard(workspace);
    expect(await (await many.start({ repo: "shop" })).json()).toEqual({ repo: "shop", started: true, state: "running", message: "updating the areas and concepts of shop" });
    expect(many.calls.map(({ command, cwd }) => [command, cwd])).toEqual([[["/bin/tmb", "index", "shop", "--json"], workspace.dir]]);
    const one = dashboard(oneRepo);
    expect((await one.start({})).status).toBe(200);
    expect(one.calls[0]!.command).toEqual(["/bin/tmb", "index", "--json"]);
    expect(await one.of(null)).toMatchObject({ state: "running" });
    expect(updateCommand(null, SELF)).toEqual(["/bin/tmb", "index", "--json"]);
  });

  test("a second request for the repo joins its update, and one for another repo is refused until it ended", async () => {
    const { calls, start } = dashboard(workspace);
    await start({ repo: "shop" });
    expect(await (await start({ repo: "shop" })).json()).toMatchObject({ started: false, state: "running", message: "the areas and concepts of shop are already being updated" });
    const other = await start({ repo: "api" });
    expect(other.status).toBe(409);
    expect(await messageOf(other)).toBe("shop is being updated, and one repo is updated at a time; try again once it ended");
    expect(calls).toHaveLength(1);
    await calls[0]!.end(0);
    expect((await start({ repo: "api" })).status).toBe(200);
  });

  test("starting and stopping need the page's token", async () => {
    const { calls, start, stop } = dashboard(workspace);
    expect((await start({ repo: "shop" }, "wrong")).status).toBe(403);
    expect(calls).toHaveLength(0);
    await start({ repo: "shop" });
    expect((await stop({ repo: "shop" }, "wrong")).status).toBe(403);
    expect(calls[0]!.stops).toBe(0);
  });

  test("a repo that is none of the project's, and a name that is no text, start nothing", async () => {
    const { calls, start } = dashboard(workspace);
    expect((await start({ repo: "nope" })).status).toBe(404);
    expect((await start({ repo: 3 })).status).toBe(400);
    expect((await start({})).status).toBe(409);
    expect(calls).toHaveLength(0);
  });
});

describe("an update's state", () => {
  test("follows the command's lines from its step to its run to its outcome", async () => {
    const { calls, start, list, of } = dashboard(workspace);
    expect(await list()).toEqual([{ repo: "api", state: "idle" }, { repo: "shop", state: "idle" }]);
    await start({ repo: "shop" });
    const [call] = calls;
    call!.say({ event: "step", step: "building" });
    expect(await of("shop")).toEqual({ repo: "shop", state: "running", since: expect.any(String), step: { name: "building" }, runId: null, stopping: false });
    call!.say({ event: "step", step: "writing", areas: 1, concepts: 20 });
    call!.say({ event: "run", runId: "RUN1" });
    expect(await of("shop")).toMatchObject({ step: { name: "writing", areas: 1, concepts: 20 }, runId: "RUN1" });
    call!.say({ event: "outcome", ...OUTCOME });
    await call!.end(0);
    expect(await of("shop")).toEqual({ repo: "shop", state: "ended", endedAt: expect.any(String), outcome: OUTCOME });
    expect(await of("api")).toEqual({ repo: "api", state: "idle" });
  });

  test("an end with no outcome is a failure at its step, with the last lines of stderr as the reason", async () => {
    const { calls, start, of } = dashboard(workspace);
    await start({ repo: "shop" });
    calls[0]!.say("not JSON");
    calls[0]!.say({ event: "step", step: "building" });
    await calls[0]!.end(134, Array.from({ length: REASON_LINES + 3 }, (_, i) => `line ${i}`).join("\n"));
    const { outcome } = await of("shop");
    expect(outcome).toMatchObject({ ...WITHOUT_OUTCOME, state: "failed", failedStep: "building" });
    expect(outcome.reason.split("\n")).toHaveLength(REASON_LINES);
    expect(outcome.reason).toEndWith(`line ${REASON_LINES + 2}`);
    await start({ repo: "shop" });
    await calls[1]!.end(9);
    expect((await of("shop")).outcome).toMatchObject({ state: "failed", failedStep: null, reason: "the command ended with exit code 9 and gave no reason" });
  });

  test("a failure's reason holds no terminal escape sequence, from stderr or from the outcome, and keeps its line breaks", async () => {
    const { calls, start, of } = dashboard(workspace);
    await start({ repo: "shop" });
    await calls[0]!.end(1, "\x1b[31merror: no code-graph\x1b[0m\n\x1b[2m  at load\x1b[22m\n\x1b[0m\n");
    expect((await of("shop")).outcome.reason).toBe("error: no code-graph\n  at load");
    await start({ repo: "shop" });
    calls[1]!.say({ event: "outcome", ...OUTCOME, state: "failed", reason: "\x1b[31mthe host\x1b[0m\nexited" });
    await calls[1]!.end(1);
    expect((await of("shop")).outcome.reason).toBe("the host\nexited");
  });

  test("a command that cannot run is a failure that says why, and the next one may start", async () => {
    const { calls, start, of } = dashboard(workspace);
    await start({ repo: "shop" });
    await calls[0]!.fail(new Error("no such file /bin/tmb"));
    expect((await of("shop")).outcome).toMatchObject({ state: "failed", reason: "the command could not run: no such file /bin/tmb" });
    const refusing = graphDashboard(workspace, () => Promise.reject(new Error("no build here")), undefined, () => {
      throw new Error("no such file /bin/tmb");
    });
    for (const _ of ["first", "again"]) expect((await refusing.postTo("/api/graph/update", { repo: "shop" })).status).toBe(200);
    expect(refusing.updates.list().find((u) => u.repo === "shop")).toMatchObject({ state: "ended", outcome: { state: "failed", reason: "the command could not run: no such file /bin/tmb" } });
  });
});

describe("stopping an update", () => {
  test("tells the command once, shows that it stops, and ends as the command's outcome says", async () => {
    const { calls, start, stop, of } = dashboard(workspace);
    await start({ repo: "shop" });
    expect((await stop({ repo: "api" })).status).toBe(409);
    expect(await (await stop({ repo: "shop" })).json()).toEqual({ repo: "shop", stopping: true, message: "stopping the update of shop" });
    await stop({ repo: "shop" });
    expect(calls[0]!.stops).toBe(1);
    expect(await of("shop")).toMatchObject({ state: "running", stopping: true });
    calls[0]!.say({ event: "outcome", ...OUTCOME, state: "stopped" });
    await calls[0]!.end(143);
    expect((await of("shop")).outcome).toEqual({ ...OUTCOME, state: "stopped" });
    const late = await stop({ repo: "shop" });
    expect(late.status).toBe(409);
    expect(await messageOf(late)).toBe("no update of shop is running");
  });

  test("one stopped before its command listened, so with no outcome, is stopped and no failure", async () => {
    const { calls, start, stop, of } = dashboard(workspace);
    await start({ repo: "shop" });
    await stop({ repo: "shop" });
    await calls[0]!.end(143);
    expect((await of("shop")).outcome).toEqual({ ...WITHOUT_OUTCOME, state: "stopped", runId: null, failedStep: null, reason: null });
  });

  test("closing stops the update that runs and waits for its end; with none it is done at once", async () => {
    const { calls, start, updates } = dashboard(workspace);
    await updates.close();
    await start({ repo: "shop" });
    let isClosed = false;
    const closed = updates.close().then(() => (isClosed = true));
    await Bun.sleep(0);
    expect([calls[0]!.stops, isClosed]).toEqual([1, false]);
    await calls[0]!.end(143);
    await closed;
  });
});
