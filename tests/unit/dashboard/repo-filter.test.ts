// The header's Repo filter: shown only in a workspace of several repos, naming the chosen repo in
// words and marking it with a check and aria-checked, an unknown repo in the address taken out of it,
// and every page link, the dock's included, keeping the chosen repo.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { MenuView, RepoFilterReport } from "./repo-filter-render.ts";
import { stepNamed } from "./steps-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "repo-filter-render.ts");
const REPO = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "repo.ts");

type Rules = {
  chosenRepo(named: string | null, repos: readonly string[]): string | null;
  showsRepoMenu(repos: readonly string[]): boolean;
  repoRead(path: string, chosen: string | null): string;
  inRepo(text: string, chosen: string | null): string;
};

let report: RepoFilterReport;
let chosenRepo: Rules["chosenRepo"];
let showsRepoMenu: Rules["showsRepoMenu"];
let repoRead: Rules["repoRead"];
let inRepo: Rules["inRepo"];

beforeAll(async () => {
  const proc = Bun.spawn(["bun", RENDER], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`repo-filter-render.ts exited ${code}: ${err}`);
  report = JSON.parse(out) as RepoFilterReport;
  ({ chosenRepo, showsRepoMenu, repoRead, inRepo } = (await import(REPO)) as Rules);
});

const step = (name: string): MenuView => stepNamed(report.steps, name);

const marked = (view: MenuView) => view.items.filter((i) => i.checked === "true" || i.checkShown).map((i) => i.name);

describe("the Repo filter's rules", () => {
  test("the address's repo is chosen only when the workspace has it", () => {
    expect(chosenRepo("shop", ["shop", "tools/lint"])).toBe("shop");
    expect(chosenRepo("nope", ["shop", "tools/lint"])).toBeNull();
    expect(chosenRepo(null, ["shop"])).toBeNull();
  });

  test("the menu shows only in a workspace of more than one repo", () => {
    expect(showsRepoMenu([])).toBe(false);
    expect(showsRepoMenu(["solo"])).toBe(false);
    expect(showsRepoMenu(["shop", "tools/lint"])).toBe(true);
  });

  test("a page's read names the chosen repo, after any query of its own", () => {
    expect(repoRead("tasks", null)).toBe("tasks");
    expect(repoRead("tasks", "tools/lint")).toBe("tasks?repo=tools%2Flint");
    expect(repoRead("runs?limit=300", "shop")).toBe("runs?limit=300&repo=shop");
  });

  test("an empty page names the chosen repo in words", () => {
    expect(inRepo("No Open Issues", "shop")).toBe("No Open Issues in shop");
    expect(inRepo("No Open Issues", null)).toBe("No Open Issues");
  });
});

describe("the Repo menu in the header", () => {
  test("is absent in a project of one repo", () => {
    expect(step("project of one repo").shown).toBe(false);
    expect(step("one repo").shown).toBe(false);
  });

  test("an unknown repo in the address reads as All repos and leaves the address", () => {
    const view = step("unknown repo in the address");
    expect(view.hash).toBe("#/tasks?state=done");
    expect(view.label).toBe("All repos");
    expect(marked(view)).toEqual(["All repos"]);
  });

  test("names the chosen repo as text and marks it, alone, by a check and aria-checked", () => {
    const view = step("tools/lint chosen");
    expect(view.label).toBe("tools/lint");
    expect(view.items.map((i) => i.name)).toEqual(["All repos", "shop", "tools/lint"]);
    expect(view.items.find((i) => i.name === "tools/lint")).toEqual({ name: "tools/lint", checked: "true", checkShown: true });
    expect(marked(view)).toEqual(["tools/lint"]);
  });

  test("opens on the chosen entry, moves with the arrow keys, and Escape gives focus back to the button", () => {
    expect(step("open")).toMatchObject({ expanded: "true", focus: "item:tools/lint" });
    expect(step("arrow down wraps to the first").focus).toBe("item:All repos");
    expect(step("arrow down").focus).toBe("item:shop");
    expect(step("escape")).toMatchObject({ expanded: "false", focus: "trigger", hash: "#/runs?repo=tools%2Flint" });
    expect(step("open by keyboard")).toMatchObject({ expanded: "true", focus: "item:tools/lint" });
    expect(step("arrow up").focus).toBe("item:shop");
  });

  test("choosing a repo puts it in the address, closes the menu and gives focus back to the button", () => {
    expect(step("choose shop")).toMatchObject({ hash: "#/runs?repo=shop", label: "shop", expanded: "false", focus: "trigger" });
  });
});

describe("links keep the chosen repo", () => {
  test("the dock's links carry it to every page", () => {
    expect(report.dockHrefs).toEqual(["#/overview?repo=shop", "#/code?repo=shop"]);
  });

  test("page and record links carry it", () => {
    expect(report.links.page).toBe("#/issues?repo=shop");
    expect(report.links.entity).toBe("#/tasks?feature=F1&repo=shop");
  });

  test("choosing keeps a page's own filters, and opens the Code Graph on the chosen repo's graph", () => {
    expect(report.links.choosingOnTasks).toBe("#/tasks?state=done&repo=tools%2Flint");
    expect(report.links.choosingAll).toBe("#/tasks?state=done");
    expect(report.links.choosingOnCode).toBe("#/code?repo=tools%2Flint");
  });
});

describe("links keep the selected account", () => {
  test("page links and a page opened afresh carry it with the repo, and choosing a repo keeps it", () => {
    expect(report.links.withAccount).toEqual({ page: "#/pulls?state=open&repo=shop&account=mona", choosingOnCode: "#/code?account=mona", fresh: "#/code/databases?repo=shop&account=mona", read: "issues/new?x=1&repo=shop" });
  });
});
