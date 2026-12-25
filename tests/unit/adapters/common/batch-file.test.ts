// How tmb starts a host program that is a batch file (trustmybot/tmb#903). The text checks run everywhere;
// the last test runs a real .cmd, so only on Windows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { programCall } from "../../../../src/adapters/common/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const CMD = "C:\\Program Files\\npm\\claude.cmd";
/** The command line's text after the batch file's own name, without the quotes around the whole. */
const written = (...args: string[]) => programCall(CMD, args, "win32", "cmd.exe").args.at(-1)!.slice(`""${CMD}" `.length, -1);

describe("a program that is no batch file", () => {
  test("is started straight, on every platform", () => {
    const args = ["mcp", "add", "a b", 'say "hi"'];
    expect(programCall("/usr/local/bin/claude", args, "darwin")).toEqual({ file: "/usr/local/bin/claude", args, verbatim: false });
    expect(programCall("/odd/claude.cmd", args, "linux")).toEqual({ file: "/odd/claude.cmd", args, verbatim: false });
    expect(programCall("/odd/claude.bat", args, "darwin")).toEqual({ file: "/odd/claude.bat", args, verbatim: false });
    expect(programCall("C:\\claude.exe", args, "win32")).toEqual({ file: "C:\\claude.exe", args, verbatim: false });
    expect(programCall("C:\\claude.ps1", args, "win32")).toEqual({ file: "C:\\claude.ps1", args, verbatim: false });
  });
});

describe("a batch file on Windows", () => {
  test("is run by cmd.exe, its name in quotes and the whole line in quotes", () => {
    expect(programCall(CMD, ["mcp", "remove", "-s", "local", "tmb"], "win32", "cmd.exe")).toEqual({
      file: "cmd.exe",
      args: ["/e:ON", "/v:OFF", "/d", "/c", `""${CMD}" mcp remove -s local tmb"`],
      verbatim: true,
    });
    expect(programCall("C:\\npm\\CLAUDE.CMD", [], "win32", "C:\\Windows\\System32\\cmd.exe")).toEqual({
      file: "C:\\Windows\\System32\\cmd.exe",
      args: ["/e:ON", "/v:OFF", "/d", "/c", '""C:\\npm\\CLAUDE.CMD""'],
      verbatim: true,
    });
    expect(programCall("C:\\npm\\claude.bat", [], "win32", "cmd.exe").verbatim).toBe(true);
    expect(programCall("C:\\npm\\CLAUDE.BAT", [], "win32", "cmd.exe").verbatim).toBe(true);
  });

  test("gets a plain argument bare, and one with a space, a sign cmd.exe reads, or nothing in it in quotes", () => {
    expect(written("C:\\Users\\me\\tmb-dev.exe", "--host", "claude-code", "é")).toBe("C:\\Users\\me\\tmb-dev.exe --host claude-code é");
    expect(written("C:\\Users\\A B\\tmb.exe", "a&b", "a|b", "x^y", "x!y", "a<b", "a>b", "(a)", "a,b", "a;b", "a=b", "")).toBe(
      '"C:\\Users\\A B\\tmb.exe" "a&b" "a|b" "x^y" "x!y" "a<b" "a>b" "(a)" "a,b" "a;b" "a=b" ""',
    );
  });

  test("gets a quote doubled, backslashes doubled only before a quote, and no variable read from a percent sign", () => {
    expect(written('say "hi"')).toBe('"say ""hi"""');
    expect(written('say "hi & more"')).toBe('"say ""hi & more"""');
    expect(written('C:\\dir\\"x')).toBe('"C:\\dir\\\\""x"');
    expect(written("C:\\my dir\\")).toBe('"C:\\my dir\\\\"');
    expect(written("C:\\dir\\")).toBe('"C:\\dir\\\\"');
    expect(written("%PATH%")).toBe('"%%cd:~,%PATH%%cd:~,%"');
    expect(written("100%")).toBe('"100%%cd:~,%"');
    expect(written("%%")).toBe('"%%cd:~,%%%cd:~,%"');
    expect(programCall("C:\\Users\\100%\\claude.cmd", ["--version"], "win32", "cmd.exe").args.at(-1)).toBe(
      '""C:\\Users\\100%%cd:~,%\\claude.cmd" --version"',
    );
  });

  test("is given no argument with a line break or NUL, which would cut the command short", () => {
    expect(() => programCall(CMD, ["a\nb"], "win32", "cmd.exe")).toThrow("line break or NUL");
    expect(() => programCall(CMD, ["a\rb"], "win32", "cmd.exe")).toThrow("line break or NUL");
    expect(() => programCall(CMD, ["a\0b"], "win32", "cmd.exe")).toThrow("line break or NUL");
    expect(() => programCall("C:\\bad\n\\claude.cmd", [], "win32", "cmd.exe")).toThrow("line break, or NUL");
  });
});

describe.if(process.platform === "win32")("a real .cmd", () => {
  test("passes each argument on as it is", () => {
    const folder = mkdtempSync(path.join(tmpdir(), "tmb batch file "));
    try {
      const script = path.join(folder, "say.js");
      writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)))\n");
      const file = path.join(folder, "say.cmd");
      writeFileSync(file, `@"${process.execPath}" "${script}" %*\r\n`);
      const args = [
        "mcp",
        "add",
        "--",
        "C:\\Users\\A B\\tmb.exe",
        'say "hi" & more',
        'say "hi & more"',
        "%PATH%",
        "100%",
        "a^b",
        "a|b",
        "x!y",
        "C:\\my dir\\",
        "",
        "é",
      ];
      const call = programCall(file, args);
      const result = spawnSync(call.file, call.args, { encoding: "utf8", windowsVerbatimArguments: call.verbatim });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(args);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
