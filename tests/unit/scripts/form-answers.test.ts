import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyFormAnswers, mappedAnswer, parseArgs } from "../../../scripts/form-answers.ts";
import { type Gh, readLabelsFile, ROOT } from "../../../scripts/labels.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const file = readLabelsFile();
const ISSUE = "repos/owner/repo/issues/7";
const API = ["-H", "X-GitHub-Api-Version: 2026-03-10"];
const areaWrite = (label: string) => ["api", "--method", "POST", `${ISSUE}/labels`, "-f", `labels[]=${label}`];
const priorityWrite = (value: string) => ["api", "--method", "POST", `${ISSUE}/issue-field-values`, ...API, "-F", "issue_field_values[][field_id]=41722582", "-f", `issue_field_values[][value]=${value}`];
const filed = (impact: string, area: string) => `### What happened\n\nIt broke.\n\n### Impact\n\n${impact}\n\n### Area\n\n${area}\n\n### Workaround\n\n_No response_`;

/** Runs the script on one issue against a stubbed gh; `failing` names the path whose POST gh refuses. */
function run(issue: { body: string | null; labels?: string[]; fields?: number[]; failing?: string }) {
  const writes: string[][] = [];
  const gh: Gh = (args) => {
    if (args.includes("POST")) {
      writes.push(args);
      if (issue.failing !== undefined && args.includes(`${ISSUE}/${issue.failing}`)) return { status: 1, stdout: "", stderr: `HTTP 403 on ${issue.failing}` };
      return { status: 0, stdout: "[]", stderr: "" };
    }
    const answer = args[1] === ISSUE
      ? { body: issue.body, labels: (issue.labels ?? []).map((name) => ({ name })) }
      : (issue.fields ?? []).map((id) => ({ issue_field_id: id, value: 1 }));
    return { status: 0, stdout: JSON.stringify(answer), stderr: "" };
  };
  let error = "";
  try {
    applyFormAnswers(file, { gh, repo: "owner/repo", issue: "7", log: () => {} });
  } catch (thrown) {
    error = (thrown as Error).message;
  }
  return { writes, error };
}

describe("an issue's form answers", () => {
  for (const [impact, value] of Object.entries({ "Blocks all work with tmb": "High", "Blocks one task, has a workaround": "Medium", "Annoying or cosmetic": "Low" })) {
    test(`Impact "${impact}" sets ${value}`, () => {
      expect(run({ body: filed(impact, "_No response_") })).toEqual({ writes: [priorityWrite(value)], error: "" });
    });
  }

  for (const [area, label] of Object.entries(file.mapping)) {
    test(`Area "${area}" sets ${label}`, () => {
      expect(run({ body: filed("_No response_", area) })).toEqual({ writes: [areaWrite(label)], error: "" });
    });
  }

  test("an area label or a Priority already there is kept, and other labels and fields do not count", () => {
    const body = filed("Annoying or cosmetic", "Dashboard");
    expect(run({ body, labels: ["area/workflow"] }).writes).toEqual([priorityWrite("Low")]);
    expect(run({ body, fields: [41722582] }).writes).toEqual([areaWrite("area/dashboard")]);
    expect(run({ body, labels: ["theme/tech-debt"], fields: [5] }).writes).toEqual([areaWrite("area/dashboard"), priorityWrite("Low")]);
  });

  test("a body with neither heading, or none at all, changes nothing", () => {
    expect(run({ body: "Dashboard\n\nAnnoying or cosmetic" })).toEqual({ writes: [], error: "" });
    expect(run({ body: null })).toEqual({ writes: [], error: "" });
  });

  test("a failed write still tries the other, then fails with gh's error", () => {
    const body = filed("Annoying or cosmetic", "Dashboard");
    for (const failing of ["labels", "issue-field-values"]) {
      const { writes, error } = run({ body, failing });
      expect(writes).toHaveLength(2);
      expect(error).toContain(`HTTP 403 on ${failing}`);
    }
  });
});

describe("mappedAnswer", () => {
  const read = (body: string) => mappedAnswer(body, "Area", file.mapping);

  test("takes only an exact option, alone under its heading", () => {
    expect(read("### Area\n\nDashboard")).toBe("area/dashboard");
    expect(read("### Area\r\n\r\nDashboard\r\n")).toBe("area/dashboard");
    for (const answer of ["dashboard", "Dashboard ", "Dashboard; rm -rf /", "$(id)", "constructor", "Dashboard\nmore text", ""]) {
      expect(read(`### Area\n\n${answer}`)).toBeNull();
    }
    expect(read("### Area\nDashboard")).toBeNull();
    expect(read("### Area")).toBeNull();
  });

  test("a fake heading with no option is passed over, and answers that disagree count as none", () => {
    expect(read("### Area\n\nanything\n\n### Area\n\nDashboard")).toBe("area/dashboard");
    expect(read("### Area\n\nRecord\n\n### Area\n\nDashboard")).toBeNull();
  });
});

describe("running it", () => {
  test("parseArgs takes an issue number of digits and a repo", () => {
    expect(parseArgs(["12"])).toEqual({ issue: "12", repo: "trustmybot/tmb" });
    expect(parseArgs(["12", "--repo", "owner/repo"])).toEqual({ issue: "12", repo: "owner/repo" });
    for (const argv of [[], [""], ["0"], ["12/labels"], ["12; id"], ["12\n"]]) expect(() => parseArgs(argv)).toThrow("must be digits");
    for (const argv of [["12", "--repo"], ["12", "--force", "x"], ["12", "--repo", "a/b", "c"]]) expect(() => parseArgs(argv)).toThrow("unknown arguments");
    expect(() => parseArgs(["12", "--repo", "a/b/c"])).toThrow("owner/name");
  });

  test("the workflow runs on opened issues and by hand, with no expression in a shell command", () => {
    const workflow = Bun.YAML.parse(readFileSync(join(ROOT, ".github", "workflows", "form-answers.yml"), "utf8")) as {
      on: { issues: { types: string[] }; workflow_dispatch: { inputs: Record<string, { required: boolean }> } };
      permissions: Record<string, string>;
      jobs: Record<string, { steps: { run?: string }[] }>;
    };
    expect(workflow.on.issues.types).toEqual(["opened"]);
    expect(workflow.on.workflow_dispatch.inputs.issue!.required).toBe(true);
    expect(workflow.permissions).toEqual({ contents: "read", issues: "write" });
    const commands = Object.values(workflow.jobs).flatMap((job) => job.steps.flatMap((step) => step.run ?? []));
    expect(commands).toEqual(['bun scripts/form-answers.ts "$NUMBER" --repo "$REPO"']);
  });
});
