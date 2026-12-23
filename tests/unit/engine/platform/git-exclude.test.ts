// tmb's lines in `.git/info/exclude` live in one section between two comment lines that name tmb, so a
// line of the user's that reads the same as one of tmb's is never changed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addExcludeLine, keepOutOfGit, releaseFromGit, removeExcludeLine } from "../../../../src/engine/platform/index.ts";
import { excludeLines, git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const START = "# tmb: start of the lines tmb added; tmb takes them out again";
const END = "# tmb: end";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-exclude-section-"));
  file = path.join(dir, "exclude");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const text = () => readFileSync(file, "utf8");
const section = (...lines: string[]) => [START, ...lines, END, ""].join("\n");

describe("tmb's section of .git/info/exclude", () => {
  test("adds lines inside one section, once, and the section goes with its last line", () => {
    writeFileSync(file, "# mine\nfoo");
    expect(addExcludeLine(file, "/.tmb/")).toBe(true);
    expect(addExcludeLine(file, "/.mcp.json")).toBe(true);
    expect(addExcludeLine(file, "/.tmb/")).toBe(false);
    expect(text()).toBe(`# mine\nfoo\n${section("/.tmb/", "/.mcp.json")}`);

    expect(removeExcludeLine(file, "/.tmb/")).toBe(true);
    expect(text()).toBe(`# mine\nfoo\n${section("/.mcp.json")}`);
    expect(removeExcludeLine(file, "/.mcp.json")).toBe(true);
    expect(text()).toBe("# mine\nfoo\n");
  });

  test("never changes a line outside the section, even one that reads the same", () => {
    const user = "/.mcp.json\n";
    writeFileSync(file, user);
    expect(addExcludeLine(file, "/.mcp.json")).toBe(false);
    expect(removeExcludeLine(file, "/.mcp.json")).toBe(false);
    expect(text()).toBe(user);

    writeFileSync(file, `${user}${section("/.mcp.json", "/.tmb/")}${user}`);
    expect(removeExcludeLine(file, "/.mcp.json")).toBe(true);
    expect(removeExcludeLine(file, "/.tmb/")).toBe(true);
    expect(text()).toBe(`${user}${user}`);
  });

  test("with its end line missing, keeps every line of the user's", () => {
    writeFileSync(file, `${START}\n/.tmb/\n/.mcp.json\n\n/.mcp.json\nfoo\n`);
    expect(removeExcludeLine(file, "/.mcp.json")).toBe(true);
    expect(text()).toBe(`${START}\n/.tmb/\n\n/.mcp.json\nfoo\n`);
    expect(addExcludeLine(file, "/new")).toBe(true);
    expect(text()).toBe(`${START}\n/.tmb/\n/new\n\n/.mcp.json\nfoo\n`);
    expect(removeExcludeLine(file, "/.tmb/")).toBe(true);
    expect(removeExcludeLine(file, "/new")).toBe(true);
    expect(text()).toBe("\n/.mcp.json\nfoo\n");
  });

  test("reads a section saved with CRLF line endings", () => {
    writeFileSync(file, `mine\r\n${START}\r\n/.tmb/\r\n${END}\r\n`);
    expect(removeExcludeLine(file, "/.tmb/")).toBe(true);
    expect(text()).toBe("mine\r\n");
  });
});

describe("keepOutOfGit and releaseFromGit", () => {
  test("a project in a subfolder of its repo, a linked worktree and special characters get the line git reads", () => {
    const project = path.join(dir, "repo");
    git(dir, "init", "-q", project);
    git(project, "commit", "--allow-empty", "-q", "-m", "first");
    const sub = path.join(project, "mono", "pk[g]");
    mkdirSync(sub, { recursive: true });
    expect(keepOutOfGit(sub, [{ path: "out dir", folder: true }, { path: ".tmb/x*.db" }])).toBe(2);
    expect(excludeLines(project)).toEqual(["/mono/pk\\[g]/out dir/", "/mono/pk\\[g]/.tmb/x\\*.db"]);
    expect(keepOutOfGit(sub, [{ path: "out dir", folder: true }])).toBe(0);

    const tree = mkdtempSync(path.join(project, "wt-"));
    git(project, "worktree", "add", "-q", "-b", "side", path.join(tree, "w"));
    expect(keepOutOfGit(path.join(tree, "w"), [{ path: "gen.txt" }])).toBe(1);
    expect(excludeLines(project)).toContain("/gen.txt");

    expect(releaseFromGit(sub, [{ path: "out dir", folder: true }, { path: ".tmb/x*.db" }])).toBe(2);
    expect(excludeLines(project)).toEqual(["/gen.txt"]);
  });
});
