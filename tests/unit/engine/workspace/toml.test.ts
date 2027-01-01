// Setting one key of a TOML text, with every byte that is not its value kept.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { withTomlKey } from "../../../../src/engine/workspace/toml.ts";

setDefaultTimeout(30_000);

const PATH = ["a", "b", "key"];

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
