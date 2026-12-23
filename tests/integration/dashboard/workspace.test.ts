// The dashboard's Code page in a workspace of several repos (trustmybot/tmb#142, #163): the page
// lists the repos first, and each graph read names the repo whose graph it reads.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { graphDbPath, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { git } from "../../lib/git.ts";
import { gitRepo } from "../../lib/project.ts";
import { onceBuilt } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = REPO_ROOT;
const CLI = path.join(ROOT, "src", "cli", "index.ts");

let scratch: string;
let child: ChildProcess;
let base: string;

/** A repo of the workspace with one file of its own. */
function makeRepo(name: string, source: string): void {
  gitRepo(path.join(scratch, name), { "src/main.ts": source });
}

function startDashboard(projectDir: string): Promise<string> {
  child = spawn(process.execPath, [`--config=${path.join(ROOT, "bunfig.toml")}`, CLI, "dashboard", "--port", "0", "--project", projectDir], {
    cwd: scratch,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tmb dashboard did not start: ${stderr}`)), 30_000);
    child.once("exit", (code) => reject(new Error(`tmb dashboard exited ${code}: ${stderr}`)));
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const match = /: (http:\/\/127\.0\.0\.1:\d+\/)$/.exec(line);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
  });
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-ws-")));
  makeRepo("shop", "export function checkout(): number {\n  return [1, 2].map((n) => n * 2).length;\n}\n");
  makeRepo("tools/lint", "export function lint(): void {}\n");
  gitRepo(path.join(scratch, "api"), {
    "src/app.py": "def serve():\n    return 1\n\n\ndef stop():\n    return 0\n",
    "src/client.ts": "export function call(): number {\n  return 1;\n}\n",
    "src/server.ts": "export class Server {\n  start(): void {}\n}\n",
  });
  makeRepo("broken", "export function broken(): void {}\n");
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, { kind: "human" }, "repos", { shop: { base_branch: "main" }, "tools/lint": { base_branch: "main" }, api: { base_branch: "main" }, broken: { base_branch: "main" } });
  opened.store.close();
  base = await startDashboard(scratch);
}, 60_000);

afterAll(() => {
  child?.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const get = (route: string) => fetch(new URL(`api/${route}`, base));

const graphFileOf = (repo: string) => graphDbPath(scratch, repo);


test("lists the workspace's repos for the page to show first", async () => {
  expect(await (await get("graph/repos")).json()).toEqual({ repos: ["api", "broken", "shop", "tools/lint"] });
});

test("each read names its repo and reads that repo's own graph", async () => {
  const shop = (await (await onceBuilt(() => get("graph/tree?path=.&repo=shop"))).json()) as any;
  expect(shop.functions).toBe(2);
  const lint = (await (await onceBuilt(() => get("graph/tree?path=src&repo=tools%2Flint"))).json()) as any;
  expect(lint.children.map((c: any) => [c.path, c.functions])).toEqual([["src/main.ts", 1]]);
  const hits = (await (await get("graph/search?q=lint&repo=tools%2Flint")).json()) as any;
  const id = hits.hits.find((h: any) => h.qualifiedName === "lint").id;
  expect(((await (await get(`graph/function/${id}?repo=tools%2Flint`)).json()) as any).name).toBe("lint");
});

test("a read that names no repo, or one the workspace does not have, is refused, never guessed", async () => {
  expect((await get("graph/tree?path=.")).status).toBeGreaterThanOrEqual(400);
  expect((await get("graph/tree?path=.&repo=nope")).status).toBe(404);
  // The databases' reads answer as the code graph's do.
  for (const route of ["graph/databases", "graph/database"]) {
    expect((await get(route)).status).toBe((await get("graph/tree?path=.")).status);
    expect((await get(`${route}?repo=nope`)).status).toBe(404);
  }
  expect((await get("graph/databases?repo=shop")).status).toBe(200);
});

type RepoCard = { repo: string; state: string; commit?: string; indexedAt?: string; files?: number; symbols?: number; languages?: { language: string | null; files: number }[]; reason?: string };
const cardsNow = async () => ((await (await get("graph/repo-cards")).json()) as { repos: RepoCard[] }).repos;
const cardOf = async (repo: string) => (await cardsNow()).find((card) => card.repo === repo)!;

test("the repos' cards say a graph is not built yet, and reading them builds none", async () => {
  const api = path.join(scratch, "api");
  expect(await cardOf("api")).toEqual({ repo: "api", state: "not_indexed" });
  expect(((await (await get("graph/status?repo=api")).json()) as any).commit).toBeNull();
  expect(existsSync(graphFileOf("api"))).toBe(false);
  expect((await onceBuilt(() => get("graph/tree?path=.&repo=api"))).status).toBe(200);
  const built = git(api, "rev-parse", "HEAD");

  // The base branch moves on: the cards still show the graph as last indexed, and reading them builds none.
  writeFileSync(path.join(api, "src", "more.ts"), "export function more(): void {}\n");
  git(api, "add", "-A");
  git(api, "commit", "-q", "-m", "more");
  const card = await cardOf("api");
  expect(card.state).toBe("indexed");
  expect(card.commit).toBe(built);
  expect(Number.isNaN(Date.parse(card.indexedAt!))).toBe(false);
  expect(await (await get("graph/status?repo=api")).json()).toEqual({ commit: built, rebuilding: false, since: null, target: git(api, "rev-parse", "HEAD"), due: true });
});

test("each indexed repo's card has its graph's files, symbols and files per language", async () => {
  const cards = await cardsNow();
  expect(cards.map((card) => card.repo)).toEqual(["api", "broken", "shop", "tools/lint"]);
  const api = cards.find((card) => card.repo === "api")!;
  // Three files: two TypeScript, one Python. Symbols as the graph counts them:
  // a module per file, three functions, the class and its method.
  expect(api).toMatchObject({ files: 3, symbols: 8, languages: [{ language: "TypeScript", files: 2 }, { language: "Python", files: 1 }] });
  const tree = (await (await get("graph/tree?path=.&repo=shop")).json()) as any;
  const shop = (await cardOf("shop")) as RepoCard;
  expect(shop.state).toBe("indexed");
  expect(shop.commit).toBe(tree.commit);
  expect(shop.languages).toEqual(tree.languages);
  expect(shop.files).toBe(tree.languages.reduce((n: number, c: { files: number }) => n + c.files, 0));
  // The module, checkout and the arrow function inside it.
  expect(shop.symbols).toBe(3);
});

test("a repo whose graph file cannot be read gets a card with no numbers, not a failed page", async () => {
  mkdirSync(path.dirname(graphFileOf("broken")), { recursive: true });
  writeFileSync(graphFileOf("broken"), "not a graph");
  const res = await get("graph/repo-cards");
  expect(res.status).toBe(200);
  const broken = ((await res.json()) as { repos: RepoCard[] }).repos.find((card) => card.repo === "broken")!;
  expect(broken.state).toBe("unreadable");
  expect(broken.files).toBeUndefined();
  expect(typeof broken.reason).toBe("string");
});
