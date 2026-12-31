// A feedback report (trustmybot/tmb#122): the bug form it follows, what it holds and how it is
// cleaned, and the issue body and form link of the two routes.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { builtInBugForm, cleanText, draftReport, feedbackRepoFrom, FORM_LINK_MAX, formLink, issueBody, KNOWN_FIELDS, parseForm, readBugForm, readDraft, REMOVED, reportValues } from "../../../../src/engine/feedback/index.ts";
import { feedbackDraft } from "../../../../src/engine/tools/handlers/index.ts";
import { DRAFT_INPUT, fakeEnv, HOME, PLANNER, project, ROOT, setUpEachTest, stateDir, withStore } from "./feedback-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("the bug form", () => {
  test("the built-in copy is the repo's form, with every field tmb fills", () => {
    expect(builtInBugForm).toBe(readFileSync(path.join(ROOT, ".github", "ISSUE_TEMPLATE", "bug.yml"), "utf8"));
    const form = parseForm(builtInBugForm, "built-in copy");
    const ids = form.fields.map((field) => field.id);
    for (const id of KNOWN_FIELDS) expect(ids).toContain(id);
    // Triage is no label on the board (docs/contributing/LABELS.md).
    expect(form.labels).toEqual([]);
  });

  test("is read from the default branch, and the built-in copy is used with the reason when it cannot be", async () => {
    const changed = builtInBugForm.replace("label: What went wrong", "label: In one sentence");
    const fresh = await readBugForm(async () => changed);
    expect(fresh.source).toBe("default branch");
    expect(fresh.fields.find((field) => field.id === "summary")?.label).toBe("In one sentence");
    const offline = await readBugForm(async () => {
      throw new Error("no network");
    });
    expect(offline).toMatchObject({ source: "built-in copy", fallbackReason: "no network" });
  });

  test("TMB_FEEDBACK_REPO names another repo, the tmb repo otherwise", () => {
    expect(feedbackRepoFrom({})).toEqual({ owner: "trustmybot", name: "tmb" });
    expect(feedbackRepoFrom({ TMB_FEEDBACK_REPO: "someone/tmb-fork" })).toEqual({ owner: "someone", name: "tmb-fork" });
    expect(feedbackRepoFrom({ TMB_FEEDBACK_REPO: "not a repo" })).toEqual({ owner: "trustmybot", name: "tmb" });
  });
});

describe("what a report holds", () => {
  test("paths are cleaned and values that look like secrets are removed", () => {
    const paths = { home: HOME, project: `${HOME}/code/app` };
    const text = [
      `at run (${HOME}/code/app/src/x.ts:3:1)`,
      `config in ${HOME}/.config/gh`,
      "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "https://bob:hunter2@example.com/repo.git",
      "API_KEY=abc123 password: 'p@ss word'",
      "Authorization: Bearer abcdefghijklmnop.qrstu",
    ].join("\n");
    const clean = cleanText(text, paths);
    expect(clean).toContain("at run (<project>/src/x.ts:3:1)");
    expect(clean).toContain("config in ~/.config/gh");
    expect(clean).not.toContain("ghp_abc");
    expect(clean).not.toContain("hunter2");
    expect(clean).not.toContain("abc123");
    expect(clean).not.toContain("p@ss");
    expect(clean).not.toContain("abcdefghijklmnop.qrstu");
    expect(clean).not.toContain(HOME);
    expect(clean.split(REMOVED).length).toBeGreaterThan(4);
  });

  test.each(["Bearer", "BEARER", "bearer", "bEaReR", "Basic", "BASIC", "basic", "bAsIc", "token", "TOKEN", "Token", "tOkEn"])(
    "cleans %s credentials by length and header context",
    (scheme) => {
      const paths = { home: null, project: null };
      expect(cleanText(`Error: ${scheme} Ab1cAb1cAb1c`, paths)).toBe(`Error: ${scheme} ${REMOVED}`);
      expect(cleanText(`AUTHORIZATION: ${scheme} Ab1c==`, paths)).toBe(`AUTHORIZATION: ${REMOVED}`);
      expect(cleanText(`Proxy-Authorization: ${scheme} Ab1c==`, paths)).toBe(`Proxy-Authorization: ${REMOVED}`);
    },
  );

  test("keeps descriptive uses of authentication scheme words", () => {
    const text = "Error: basic setup rejected bearer access token format";
    expect(cleanText(text, { home: null, project: null })).toBe(text);
  });

  test("a key is removed wherever it stands: after a hyphen, as in a removed diff line, or right after a word (trustmybot/tmb#1059)", () => {
    // Made up and put together here, so no secret scanner reads one in the file.
    const key = ["sk", "ant", "api03", "Ab1c".repeat(20)].join("-");
    const block = ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ");
    for (const text of [`-${key}`, `x-api-${key}`, `a=${key}`, `"\\n${key}"`, `key${block}\nAb1cAb1c`, `A_${block}\nAb1cAb1c`]) {
      const clean = cleanText(text, { home: null, project: null });
      expect(clean).toContain(REMOVED);
      expect(clean).not.toContain("Ab1cAb1c");
    }
  });

  test.each([
    ["ghp" + "_", "Ab1c".repeat(5)],
    ["gho" + "_", "Ab1c".repeat(9)],
    ["github" + "_pat_", "Ab1c_".repeat(4)],
    ["glpat" + "-", "Ab1c-".repeat(4) + "Z"],
    ["sk" + "-", "Ab1c".repeat(4)],
    ["sk" + "-", "some-words-and-Ab1c"],
    ["sk" + "-ant-", "Ab1c_".repeat(5) + "Z"],
    ["sk" + "-proj-", "Ab1c-".repeat(5) + "Z"],
    ["xoxb" + "-", "123-Ab1cAb1c"],
    ["AK" + "IA", "ABCD1234EFGH5678"],
    ["AS" + "IA", "ABCD1234EFGH5678"],
    ["AI" + "za", "Ab1c_".repeat(7)],
    ["ey" + "J", "Ab1cAb1c.Ab1c-Ab1c.Ab1c_Ab1c"],
  ])("each shape removed before its list moved is still removed (%#)", (prefix, rest) => {
    for (const [before, after] of [["", ""], ["-", " x"], ["key=", ","], ['"', '"'], ["a.", "\n"], ["(", ")."]] as const) {
      const clean = cleanText(`at ${before}${prefix}${rest}${after}`, { home: null, project: null });
      expect(clean).toContain(REMOVED);
      expect(clean).not.toContain(rest);
      expect(clean).not.toMatch(/Ab1c|EFGH/);
    }
  });

  test("a key that holds another's prefix, or stands right before a private key, is removed whole (trustmybot/tmb#1059)", () => {
    const nested = ["sk", "proj", "xoxb", "xAb1cAb1c", ""].join("-");
    const block = ["-----BEGIN RSA PRIVATE", " KEY-----\nAb1cAb1c"].join("");
    const glued = `\\n${["sk", "Ab1c".repeat(8)].join("-")}${block}`;
    for (const text of [nested, glued]) expect(cleanText(text, { home: null, project: null })).not.toMatch(/sk-|xoxb|Ab1c/);
  });

  test("holds the version, OS, host, command, error and event kinds; never the environment's variables", () => {
    process.env.TMB_FEEDBACK_TEST_SECRET = "sentinel-value-42";
    try {
      const values = reportValues(
        { summary: "It broke.", whatHappened: "Closing a task.", command: "task_close", error: "Error: boom\n    at x (/Users/someone/y.ts:1:1)" },
        { versionLine: "tmb-dev 1.0.0-dev.7 (abc), on the dev channel", os: "linux 6.1 (x64)", hosts: ["Fake Host 0.9"], eventKinds: ["issue created", "task updated"] },
        { home: HOME, project: null },
      );
      expect(values.version).toContain("on the dev channel");
      expect(values.error).toContain("Command or tool: task_close");
      expect(values.error).toContain("~/y.ts");
      expect(values.environment).toContain("OS: linux 6.1 (x64)");
      expect(values.environment).toContain("Host: Fake Host 0.9");
      expect(values.environment).toContain("issue created, task updated");
      expect(JSON.stringify(values)).not.toContain("sentinel-value-42");
    } finally {
      delete process.env.TMB_FEEDBACK_TEST_SECRET;
    }
  });

  test("the record gives the kinds of its newest events, never their content", async () => {
    await withStore((store) => {
      const id = store.createIssue({ kind: "human" }, { title: "Secret plan", body: "private words" });
      store.updateIssue({ kind: "human" }, id, { state: "closed" });
      // The first issue of a record with no repo makes the project folder's row (trustmybot/tmb#466).
      expect(store.recentEventKinds(10)).toEqual(["repo created", "issue created", "issue updated"]);
      expect(store.recentEventKinds(1)).toEqual(["issue updated"]);
    });
  });
});

describe("the issue body and the form link", () => {
  const form = parseForm(builtInBugForm, "built-in copy");
  const values = { summary: "It broke.", "what-happened": "Closing a task.", version: "tmb-dev 1.0.0-dev.7", error: "boom ``` fence", environment: "OS: x" };

  test("the body has the form's headings in order, the hidden line, and no answer where tmb knows none", () => {
    const body = issueBody(form, values);
    const headings = [...body.matchAll(/^### (.+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual(form.fields.map((field) => field.label));
    expect(body).toContain("### Impact\n\n_No response_");
    expect(body).toContain("````text\nboom ``` fence\n````");
    expect(body).toContain("- [x] I read this report and it contains no secrets, private code or personal paths.");
    expect(body).toContain("- [ ] I searched existing issues for this error.");
    expect(body.trimEnd().endsWith("<!-- tmb-feedback form=bug.yml -->")).toBe(true);
  });

  test("a field the form removed is not sent", async () => {
    const without = builtInBugForm.replace(/  - type: textarea\n    id: error\n[\s\S]*?(?=  - type: textarea\n    id: environment)/, "");
    expect(without).not.toContain("id: error");
    const env = fakeEnv({ fetchForm: async () => without });
    const draft = await withStore((store) => draftReport(env, { ...DRAFT_INPUT, whatHappened: DRAFT_INPUT.what_happened, error: "Error: boom" }, { projectDir: project, store }));
    expect(draft.body).not.toContain("Error: boom");
    const kept = readDraft(stateDir, draft.id)!;
    expect(Object.keys(kept.values)).not.toContain("error");
  });

  test("the link fills the form's fields by id and names the form", () => {
    const link = formLink({ owner: "trustmybot", name: "tmb" }, "bug.yml", "It broke.", values, "~/report.md");
    const url = new URL(link.url);
    expect(url.pathname).toBe("/trustmybot/tmb/issues/new");
    expect(url.searchParams.get("template")).toBe("bug.yml");
    expect(url.searchParams.get("title")).toBe("It broke.");
    expect(url.searchParams.get("what-happened")).toBe("Closing a task.");
    expect(url.searchParams.get("labels")).toBeNull();
    expect(link.shortened).toBe(false);
  });

  test("a report too long for a link keeps the first part of the error and asks for the file", () => {
    const long = { ...values, error: `Error: first line\n${"x".repeat(20_000)}` };
    const link = formLink({ owner: "trustmybot", name: "tmb" }, "bug.yml", "It broke.", long, "~/report.md");
    expect(link.shortened).toBe(true);
    expect(link.url.length).toBeLessThanOrEqual(FORM_LINK_MAX);
    const url = new URL(link.url);
    expect(url.searchParams.get("error")).toStartWith("Error: first line");
    expect(url.searchParams.get("what-happened")).toContain("Please attach the file ~/report.md here.");
  });
});
