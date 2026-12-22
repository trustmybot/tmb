// tmb's lines in `.git/info/exclude` live in one section between two comment lines that name tmb, so a
// line of the user's that reads the same as one of tmb's is never changed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addExcludeLine, removeExcludeLine } from "../../../../src/engine/platform/index.ts";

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
