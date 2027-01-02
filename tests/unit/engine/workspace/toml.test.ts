// Setting one key of a TOML text, with every byte that is not its value kept.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { addTomlTableEntry, renameTomlRootKey, tomlComments, tomlKeyLines, withoutTomlKey, withTomlKey } from "../../../../src/engine/workspace/toml.ts";

setDefaultTimeout(30_000);

const PATH = ["a", "b", "key"];

test.each(["\\U0000005F", "\\u005F"])("quoted keys decode %s only in basic strings", (escape) => {
  const key = `work${escape}balancer`;
  const literal = `'${key}'.enabled = true\n`;
  const text = `${literal}"${key}".enabled = false\n["${key}".limits.codex]\nweekly = 80\n`;
  const line = tomlKeyLines(text);
  expect(line([key, "enabled"])).toBe(1);
  expect(line(["work_balancer", "enabled"])).toBe(2);
  expect(line(["work_balancer", "limits", "codex"])).toBe(3);
  expect(withoutTomlKey(text, ["work_balancer"])).toBe(literal);
});

test("renaming a root keeps signed zero, comments, nested names and literal keys across passes", () => {
  const other = "'work\\U0000005Fbalancer'.x = 1\r\n";
  const tail = ' # work_balancer\r\nweekly=-0.0\r\n[other]\r\nwork_balancer = "work_balancer"';
  const text = other + '"work\\u005Fbalancer" . enabled=false\r\n[ "work\\U0000005Fbalancer".limits.codex ]' + tail;
  const renamed = renameTomlRootKey(text, "work_balancer", "quota_balancer");
  expect(renamed).toBe(other + "quota_balancer . enabled=false\r\n[ quota_balancer.limits.codex ]" + tail);
  expect(renameTomlRootKey(renamed, "work_balancer", "quota_balancer")).toBe(renamed);
});

test.each([
  '"host\\U0000005Froles" . other = "reviewer" # {keep}',
  '"host\\u005Froles" = { other = "reviewer" } # {keep}',
])("inserting a role follows the decoded table in %s", (text) => {
  const result = addTomlTableEntry(text, "host_roles", "codex", "planner");
  expect(Bun.TOML.parse(result)).toEqual({ host_roles: { other: "reviewer", codex: "planner" } });
  expect(result).toContain("# {keep}");
});

test("a brace in a comment cannot turn a scalar into an inline table", () => {
  expect(() => addTomlTableEntry("host_roles = false # {}", "host_roles", "codex", "planner")).toThrow("is no table");
});

describe("withTomlKey", () => {
  test.each([
    ["a value in place, its comment kept", `[a.b]\nkey = "#old"  # why\nz = 1\n`, `[a.b]\nkey = "new"  # why\nz = 1\n`],
    ["a multi-line string", `[a.b]\nkey = """\n[a.c]\n"""\nz = 1\n`, `[a.b]\nkey = "new"\nz = 1\n`],
    ["a multi-line array with comments", `[a.b]\nkey = [ # one\n  1, # two ]\n] # three\nz = 1\n`, `[a.b]\nkey = "new" # three\nz = 1\n`],
    ["an inline table", `[a.b]\nkey = { x = 1 } # why\n`, `[a.b]\nkey = "new" # why\n`],
    ["a quoted key", `[a.b]\n'key' = 1\n`, `[a.b]\n'key' = "new"\n`],
    ["a dotted key from a table above", `[a]\nb.key = 1\n`, `[a]\nb.key = "new"\n`],
    ["a value at the end of the text", `[a.b]\nkey = 1`, `[a.b]\nkey = "new"`],
    ["a value with CRLF line ends", `[a.b]\r\nkey = 1\r\nz = 1\r\n`, `[a.b]\r\nkey = "new"\r\nz = 1\r\n`],
    ["a key written as a sub-table", `[a.b]\nz = 1\n\n[a.b.key]\nx = 1\n[c]\n`, `[a.b]\nz = 1\nkey = "new"\n\n[c]\n`],
    ["a key written as dotted keys", `[a.b]\nkey.x = 1\nkey.y = 2\nz = 1\n`, `[a.b]\nz = 1\nkey = "new"\n`],
  ])("replaces %s", (_name, before, after) => {
    expect(withTomlKey(before, PATH, "new")).toBe(after);
    expect(Bun.TOML.parse(after)).toMatchObject({ a: { b: { key: "new" } } });
  });

  test.each([
    ["after the table's last key, before its sub-table", `[a.b]\nz = [\n  1,\n]\n# end\n\n[a.b.c]\nx = 1\n`, `[a.b]\nz = [\n  1,\n]\nkey = "new"\n# end\n\n[a.b.c]\nx = 1\n`],
    ["under the header of an empty table", `[a.b] # why\n[c]\n`, `[a.b] # why\nkey = "new"\n[c]\n`],
    ["after a last line with no line end", `[a.b]\nz = 1`, `[a.b]\nz = 1\nkey = "new"\n`],
    ["with the text's CRLF line ends", `[a.b]\r\nz = 1\r\n`, `[a.b]\r\nz = 1\r\nkey = "new"\r\n`],
  ])("adds a missing key %s", (_name, before, after) => {
    expect(withTomlKey(before, PATH, "new")).toBe(after);
    expect(Bun.TOML.parse(after)).toMatchObject({ a: { b: { key: "new" } } });
  });

  test("refuses a key whose table has no header", () => {
    expect(() => withTomlKey("z = 1\n", PATH, "new")).toThrow("a.b has no [a.b] header");
  });
});

describe("a text that starts with a byte order mark", () => {
  const MARK = "\uFEFF";

  test("a key and a header on the first line are found there, and a comment is read", () => {
    expect(tomlKeyLines(`${MARK}key = 1\n`)(["key"])).toBe(1);
    expect(tomlKeyLines(`${MARK}key = 1\n`, { recover: true })(["key"])).toBe(1);
    expect(tomlKeyLines(`${MARK}[a.b]\nkey = 1\n`)(PATH)).toBe(2);
    expect(tomlKeyLines(`${MARK}[a.b]\nkey = 1\n`)(["a", "b"])).toBe(1);
    expect(tomlComments(`${MARK}# why\nkey = 1\n`)).toEqual([{ line: 1, text: " why" }]);
  });

  test.each([
    ["a first-line key", ["key"], `key = 1 # why\nz = 1\n`, `key = "new" # why\nz = 1\n`],
    ["a key under a first-line header", PATH, `[a.b]\nkey = 1\nz = 1\n`, `[a.b]\nkey = "new"\nz = 1\n`],
    ["a missing key under a first-line header", PATH, `[a.b]\n[c]\n`, `[a.b]\nkey = "new"\n[c]\n`],
    ["a missing key after a first-line key", ["key"], `z = 1\n`, `z = 1\nkey = "new"\n`],
  ])("sets %s and keeps the mark first", (_name, path, before, after) => {
    expect(withTomlKey(MARK + before, path, "new")).toBe(MARK + after);
  });

  test.each([
    ["a first-line key", ["key"], `key = 1\nz = 1\n`, `z = 1\n`],
    ["the only key", ["key"], `key = 1\n`, ``],
    ["a first-line header and its table", ["a"], `[a]\nkey = 1\n[c]\nz = 1\n`, `[c]\nz = 1\n`],
  ])("removes %s and keeps the mark first", (_name, path, before, after) => {
    expect(withoutTomlKey(MARK + before, path)).toBe(MARK + after);
  });

  test("a mark anywhere else is not skipped", () => {
    expect(tomlKeyLines(`z = 1\n${MARK}key = 1\n`)(["key"])).toBeNull();
    expect(tomlKeyLines(`${MARK}${MARK}key = 1\n`)(["key"])).toBeNull();
  });
});
