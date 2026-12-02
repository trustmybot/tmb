// The terminal prompt: once input has ended, it answers null to every later question (trustmybot/tmb#535).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { PassThrough } from "node:stream";
import { TerminalPrompt } from "../../../src/cli/program/terminal.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("the terminal prompt", () => {
  // trustmybot/tmb#535: the next question used to land on the prompt's own line, then readline threw "readline was closed".
  test("once input has ended, ends the prompt's line and answers null to every later question without throwing", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const written: string[] = [];
    output.on("data", (chunk) => written.push(String(chunk)));
    const terminal = new TerminalPrompt(input, output);
    input.write("first\n");
    expect(await terminal.ask("One: ")).toBe("first");
    input.end();
    expect(await terminal.ask("Two: ")).toBeNull();
    expect(await terminal.ask("Three: ")).toBeNull();
    terminal.close();
    const text = written.join("");
    expect(text).toContain("Two: ");
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toContain("Three: ");
  });
});
