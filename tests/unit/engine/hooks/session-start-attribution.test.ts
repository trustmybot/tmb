// The two attribution lines the planner's session start gives (trustmybot/tmb#970).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { handleEvent, ATTRIBUTION_HEADING, type SessionStartTexts, writeSetting } from "../../../../src/engine/index.ts";
import { readAttribution } from "../../../../src/engine/record/index.ts";
import { HUMAN, onboarded, type Shared, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);

const shared = { project: "" } satisfies Shared;
setUpEachTest(shared);

const start = (texts: Partial<SessionStartTexts>, host = "test"): string =>
  handleEvent({ type: "session-start", projectDir: shared.project, unattended: false, host, texts: { withRole: false, ...texts } }).context;

/** The lines of the answer that read as an attribution line. */
const read = (context: string) => context.split("\n").flatMap((line) => readAttribution(line) ?? []).map(({ decidedBy, family }) => ({ decidedBy, family }));

const lines = (family: string) => [
  { decidedBy: "human" as const, family: null },
  { decidedBy: "planner" as const, family },
];

describe("the attribution lines", () => {
  test("both are given, unset or true, each reading back as the author it is for", () => {
    withStore(onboarded);
    expect(read(start({ hostFamily: "Claude" }))).toEqual(lines("Claude"));
    withStore((store) => writeSetting(store, HUMAN, "attribution", true));
    expect(read(start({ hostFamily: "Claude" }))).toEqual(lines("Claude"));
  });

  test.each([
    ["claude-opus-5-5", "Gemini", "Claude"],
    ["anthropic/claude-sonnet-5-5", "Codex", "Claude"],
    ["openrouter/openai/gpt-6-luna", "Claude", "Codex"],
    ["us.anthropic.claude-sonnet-5-5-v1:0", "Gemini", "Claude"],
    ["o3-mini", "Claude", "Codex"],
    ["gemini-helium-low", "Claude", "Gemini"],
    ["some-new-model", "Codex", "Codex"],
    ["", "Gemini", "Gemini"],
    [undefined, "Codex", "Codex"],
  ])("the planner's line for the model %p on a %s host names %s", (model, hostFamily, family) => {
    withStore(onboarded);
    expect(read(start({ hostFamily, model }))).toEqual(lines(family));
  });

  test.each([
    ["gpt-oss:20b", "Claude", "gpt-oss"],
    ["qwen3.8:27b", "Claude", "qwen3-8"],
    ["hf.co/x/Llama-3:Q4", "Codex", "Llama-3"],
    ["7b", "Claude", "Local"],
    ["claude-opus-4-6", "Codex", "claude-opus-4-6"],
  ])("in a local planner session the planner's line for %s on a %s host names %s, never the host's or vendor's family", (localModel, hostFamily, family) => {
    withStore(onboarded);
    const context = handleEvent({
      type: "session-start",
      projectDir: shared.project,
      unattended: false,
      host: "test",
      texts: { withRole: false, hostFamily, model: "claude-opus-4-6" },
      localSession: { server: "http://127.0.0.1:11434", model: localModel },
    }).context;
    expect(read(context)).toEqual(lines(family));
  });

  test("with attribution false both are given, for tmb's own record alone", () => {
    withStore(onboarded);
    withStore((store) => writeSetting(store, HUMAN, "attribution", false));
    const context = start({ hostFamily: "Claude" });
    expect(context).toContain("and a body posted to the remote ends with none.");
    expect(read(context)).toEqual(lines("Claude"));
  });

  test("a reviewer host's session start has none", () => {
    withStore(onboarded);
    withStore((store) => writeSetting(store, HUMAN, "host_roles", { test: "reviewer" }));
    expect(start({ hostFamily: "Claude" })).not.toContain(ATTRIBUTION_HEADING);
  });

  test("they survive the cuts of a budget that shortens the rest", () => {
    // Settings left unset add a section that never shortens, so the shortest text is still over the budget.
    withStore((store) => {
      for (let n = 0; n < 40; n += 1) store.createIssue({ kind: "agent", role: "planner", host: "test" }, { title: `an issue with a long title number ${n}` });
    });
    const context = start({ hostFamily: "Claude", budget: 540 });
    expect(context.length).toBeLessThanOrEqual(540);
    expect(context).toContain("cut to fit");
    expect(read(context)).toEqual(lines("Claude"));
  });
});

describe("in a workspace (trustmybot/tmb#1048)", () => {
  const section = (): string => /## Attribution lines[\s\S]*?(?=\n\n## |$)/.exec(start({ hostFamily: "Claude" }))?.[0].trimEnd() ?? "";
  const repos = (web: Record<string, unknown>, api: Record<string, unknown> = {}) => withStore((store) => writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", ...web }, api: { base_branch: "main", ...api } }));

  test("the section is word for word the same while no repo differs, and names the repos whose posts take no line where they do", () => {
    withStore(onboarded);
    const alone = section();
    expect(alone).toContain("recorded in tmb end with one of these as the last line, and so does a body posted to the remote.\n");
    repos({});
    expect(section()).toBe(alone);
    repos({ attribution: true }, { attribution: true });
    expect(section()).toBe(alone);
    repos({ attribution: false });
    expect(section()).toBe(alone.replace("posted to the remote.", "posted to the remote; one posted to web ends with none."));
    withStore((store) => writeSetting(store, HUMAN, "attribution", false));
    repos({}, { attribution: true });
    expect(section()).toBe(alone.replace("posted to the remote.", "posted to the remote; one posted to web ends with none."));
    repos({ attribution: false }, {});
    expect(section()).toBe(alone.replace("so does a body posted to the remote.", "a body posted to the remote ends with none."));
  });
});
