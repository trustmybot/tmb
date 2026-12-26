// The dashboard and the command its Update button runs, as processes: a small stand-in for `tmb index --json`,
// which starts no agent, prints its lines as it goes, crashes when told to, and ends on SIGTERM alone. Stopping
// an update, or the dashboard, ends it.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Dashboard, startDashboard } from "../../../src/dashboard/index.ts";
import { openProjectStore } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";

setDefaultTimeout(30_000);

const STAND_IN = `
import { existsSync, writeFileSync } from "node:fs";
const say = (line) => console.log(JSON.stringify(line));
if (process.argv.slice(2).join(" ") !== "index --json") process.exit(2);
if (existsSync("crash")) { console.error("code-graph did not load"); process.exit(1); }
process.once("SIGTERM", () => {
  writeFileSync("stopped", "SIGTERM");
  say({ event: "outcome", state: "stopped", runId: "RUN1", nothingOutOfDate: false, renewed: 1, removed: 0, left: 2, leftNames: { areas: ["web", "api"], concepts: [] }, removedUnasked: { areas: [], concepts: [] }, failedStep: null, reason: null });
  process.exit(143);
});
say({ event: "step", step: "building" });
say({ event: "step", step: "writing", areas: 3, concepts: 0 });
say({ event: "run", runId: "RUN1" });
setInterval(() => {}, 1000);
`;

let scratch: string;
let project: string;
let dashboard: Dashboard | null;
const ownEntry = process.argv[1]!;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-updates-")));
  project = path.join(scratch, "project");
  gitRepo(project, { "a.ts": "export const a = 1;\n" });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  const standIn = path.join(scratch, "stand-in.ts");
  writeFileSync(standIn, STAND_IN);
  // The dashboard runs its own program again for an update, which this makes the stand-in.
  process.argv[1] = standIn;
  dashboard = startDashboard({ projectDir: project, port: 0 });
});

afterEach(async () => {
  await dashboard?.stop();
  process.argv[1] = ownEntry;
  rmSync(scratch, { recursive: true, force: true });
});

const api = (route: string, init?: RequestInit) => fetch(new URL(`api/${route}`, dashboard!.url), init);

async function post(route: string): Promise<void> {
  const { token } = (await (await api("token")).json()) as { token: string };
  const answer = await api(route, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: "{}" });
  expect(answer.status).toBe(200);
}

async function updateOnce(isReached: (update: any) => boolean): Promise<any> {
  for (let tries = 0; tries < 200; tries++) {
    const [update] = ((await (await api("graph/updates")).json()) as { updates: any[] }).updates;
    if (isReached(update)) return update;
    await Bun.sleep(50);
  }
  throw new Error("the update did not get there");
}

test("an update shows its step and run while it runs, and Stop ends it by SIGTERM with its outcome", async () => {
  await post("graph/update");
  expect(await updateOnce((u) => u.runId === "RUN1")).toMatchObject({ repo: null, state: "running", step: { name: "writing", areas: 3, concepts: 0 } });
  await post("graph/update/stop");
  expect(await updateOnce((u) => u.state === "ended")).toMatchObject({ outcome: { state: "stopped", renewed: 1, left: 2, leftNames: { areas: ["web", "api"] } } });
  expect(readFileSync(path.join(project, "stopped"), "utf8")).toBe("SIGTERM");
});

test("stopping the dashboard ends the update that runs before the dashboard is gone", async () => {
  await post("graph/update");
  await updateOnce((u) => u.runId === "RUN1");
  await dashboard!.stop();
  dashboard = null;
  expect(existsSync(path.join(project, "stopped"))).toBe(true);
});

test("a command that crashes fails the update with what it wrote on stderr", async () => {
  writeFileSync(path.join(project, "crash"), "");
  await post("graph/update");
  expect(await updateOnce((u) => u.state === "ended")).toMatchObject({ outcome: { state: "failed", reason: "code-graph did not load" } });
});
