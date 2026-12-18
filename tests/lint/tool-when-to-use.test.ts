// An agent picks a tool from its description, so each of tmb's own tools says what it does and when
// to use it. The rule: the description holds a clause that starts "Use it" followed by when, whenever,
// before, after, once, if or to, the form the tools whose descriptions already said so share, and the
// same trigger form scripts/check_skill.ts asks of a skill's description. A "when" inside a refusal
// ("Refused when ...") does not count. Descriptions stay short: tests/lint/tool-budget.test.ts caps them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS } from "../../src/engine/tools/handlers/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The clause that says when to use a tool. */
const WHEN_TO_USE = /\bUse it (when|whenever|before|after|once|if|to)\b/;

describe("tool descriptions say when to use the tool", () => {
  test("the check sees every operation", () => {
    expect(Object.keys(OPERATIONS).length).toBeGreaterThan(0);
  });

  test("every operation's description has a 'Use it when ...' clause", () => {
    const missing = Object.entries(OPERATIONS)
      .filter(([, operation]) => !WHEN_TO_USE.test(operation.description))
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  test("the rule rejects a description with no clause and accepts one with it", () => {
    expect(WHEN_TO_USE.test("List issues, newest first.")).toBe(false);
    expect(WHEN_TO_USE.test("Refused when the program is off.")).toBe(false);
    expect(WHEN_TO_USE.test("List issues. Use it when the Human asks what is open.")).toBe(true);
    expect(WHEN_TO_USE.test("List issues. Use it before planning.")).toBe(true);
  });
});
