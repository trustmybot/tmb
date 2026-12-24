import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allLabels,
  type Gh,
  groupSection,
  LABELS_FILE,
  LABELS_PAGE,
  main,
  parseArgs,
  parseLabelsFile,
  readLabelsFile,
  renderPage,
  ROOT,
  syncLabels,
} from "../../../scripts/labels.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const FORMS_DIR = join(ROOT, ".github", "ISSUE_TEMPLATE");

/** A gh stub: answers `label list` with these labels and records every call. */
function stubGh(onGitHub: { name: string; color: string; description: string }[]): { gh: Gh; calls: string[][] } {
  const calls: string[][] = [];
  const gh: Gh = (args) => {
    calls.push(args);
    if (args[0] === "label" && args[1] === "list") return { status: 0, stdout: JSON.stringify(onGitHub), stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  return { gh, calls };
}

const SMALL = `
[groups.type]
title = "Type"
at_least = 1
at_most = 1
labels."type/bug" = { description = "Something isn't working", color = "d73a4a" }
labels."type/docs" = { description = "Docs only", color = "fbca04" }

[groups.area]
title = "Area"
labels."area/web" = { description = "The web page", color = "5319e7" }

[mapping]
"Web" = "area/web"
`;

describe("the labels file and LABELS.md", () => {
  test("LABELS.md matches .github/labels.toml", () => {
    const page = readFileSync(LABELS_PAGE, "utf8");
    expect(renderPage(page, readLabelsFile())).toBe(page);
  });

  test("--check fails when the page differs from the file, and --write mends it", () => {
    const dir = mkdtempSync(join(tmpdir(), "labels-"));
    const page = join(dir, "LABELS.md");
    const stale = readFileSync(LABELS_PAGE, "utf8").replace("| `area/dashboard` | The local web page |", "| `area/dashboard` | Broken |");
    writeFileSync(page, stale);
    const lines: string[] = [];
    expect(main(["--check"], { page, log: (line) => lines.push(line) })).toBe(1);
    expect(lines.join("\n")).toContain("--write");
    expect(main(["--write"], { page, log: () => {} })).toBe(0);
    expect(readFileSync(page, "utf8")).toBe(readFileSync(LABELS_PAGE, "utf8"));
    expect(main(["--check"], { page, log: () => {} })).toBe(0);
  });

  test("a group with no markers on the page, or markers for a group the file lacks, is refused", () => {
    const file = parseLabelsFile(SMALL);
    expect(() => renderPage("<!-- labels.toml group=type -->\n<!-- /labels.toml -->\n", file)).toThrow("no markers for group area");
    const extra = "<!-- labels.toml group=type -->\n<!-- /labels.toml -->\n<!-- labels.toml group=area -->\n<!-- /labels.toml -->\n<!-- labels.toml group=theme -->\n<!-- /labels.toml -->\n";
    expect(() => renderPage(extra, file)).toThrow("group theme");
  });

  test("a section shows the group's count rule and every label", () => {
    const rendered = renderPage("<!-- labels.toml group=type -->\n<!-- /labels.toml -->\n<!-- labels.toml group=area -->\nold\n<!-- /labels.toml -->\n", parseLabelsFile(SMALL));
    expect(rendered).toContain("### Type — exactly one");
    expect(rendered).toContain("### Area — optional");
    expect(rendered).toContain("| `type/docs` | Docs only |");
    expect(rendered).not.toContain("old");
  });

  test("the file keeps the count rules LABELS.md states", () => {
    const groups = Object.fromEntries(readLabelsFile().groups.map((group) => [group.name, group]));
    expect(groups.type).toBeUndefined();
    expect([groups.area!.atLeast, groups.area!.atMost]).toEqual([1, 1]);
    expect(groups.status).toBeUndefined();
    expect([groups.theme!.atLeast, groups.theme!.atMost]).toEqual([null, null]);
  });
});

describe("groupSection", () => {
  const section = (description: string): string =>
    groupSection({ name: "g", title: "G", atLeast: null, atMost: null, note: null, labels: [{ name: "g/a", description, color: "000000" }] });

  test("a backslash in a description is escaped before the pipe, so neither ends the cell", () => {
    expect(section("a\\|b")).toContain("| `g/a` | a\\\\\\|b |");
    expect(section("ends in \\")).toContain("| `g/a` | ends in \\\\ |");
  });

  test("a pipe is escaped and plain text is unchanged", () => {
    expect(section("a|b")).toContain("| `g/a` | a\\|b |");
    expect(section("plain")).toContain("| `g/a` | plain |");
    expect(section("")).toContain("| `g/a` |  |");
  });
});

describe("parseLabelsFile", () => {
  test("refuses a label outside its group, a bad color, a missing description and a mapping to no label", () => {
    expect(() => parseLabelsFile(SMALL.replace('labels."area/web"', 'labels."type/web"'))).toThrow("must be written area/<value>");
    expect(() => parseLabelsFile(SMALL.replace('"5319e7"', '"purple"'))).toThrow("six lower-case hex digits");
    expect(() => parseLabelsFile(SMALL.replace('description = "Docs only", ', ""))).toThrow("description");
    expect(() => parseLabelsFile(SMALL.replace('"Web" = "area/web"', '"Web" = "area/api"'))).toThrow('mapping."Web"');
  });

  test("reads the priority answers, and refuses an unknown priority, Urgent and a bad field id", () => {
    const withPriority = (value: string, id = "7") => parseLabelsFile(`${SMALL}\n[priority]\nfield_id = ${id}\n[priority.answers]\n"Cosmetic" = "${value}"\n`);
    expect(withPriority("Low").priority).toEqual({ fieldId: 7, answers: { Cosmetic: "Low" } });
    expect(parseLabelsFile(SMALL).priority).toBeNull();
    expect(() => withPriority("Huge")).toThrow('priority.answers."Cosmetic" must be one of High, Medium, Low');
    expect(() => withPriority("Urgent")).toThrow("only a maintainer sets");
    expect(() => withPriority("Low", '"7"')).toThrow("priority.field_id");
    expect(() => withPriority("Low", "0")).toThrow("priority.field_id");
  });
});

describe("the issue forms and the labels file", () => {
  const names = new Set(allLabels(readLabelsFile()).map((label) => label.name));
  const forms = readdirSync(FORMS_DIR).filter((name) => name.endsWith(".yml") && name !== "config.yml");

  test("the forms are found", () => {
    expect(forms).toContain("bug.yml");
  });

  for (const form of forms) {
    test(`every label ${form} sets is in the file`, () => {
      const parsed = Bun.YAML.parse(readFileSync(join(FORMS_DIR, form), "utf8")) as { labels?: string[] | string };
      const labels = typeof parsed.labels === "string" ? parsed.labels.split(",").map((label) => label.trim()) : (parsed.labels ?? []);
      expect(labels.filter((label) => !names.has(label))).toEqual([]);
    });
  }

  test("each form sets its issue type and carries no type/ label", () => {
    const expected: Record<string, string> = { "bug.yml": "Bug", "feature.yml": "Feature", "improvement.yml": "Improvement", "research.yml": "Research" };
    for (const [form, type] of Object.entries(expected)) {
      const parsed = Bun.YAML.parse(readFileSync(join(FORMS_DIR, form), "utf8")) as { type?: string; labels?: string[] | string };
      const labels = typeof parsed.labels === "string" ? parsed.labels.split(",").map((label) => label.trim()) : (parsed.labels ?? []);
      expect({ form, type: parsed.type, typeLabels: labels.filter((label) => label.startsWith("type/")) }).toEqual({ form, type, typeLabels: [] });
    }
  });

  const dropdownOptions = (form: string, id: string): string[] => {
    const parsed = Bun.YAML.parse(readFileSync(join(FORMS_DIR, form), "utf8")) as { body: { id?: string; attributes: { options?: string[] } }[] };
    return parsed.body.find((field) => field.id === id)?.attributes.options ?? [];
  };

  for (const form of forms) {
    test(`each Area option on ${form} maps to an area label in the file`, () => {
      const options = dropdownOptions(form, "area");
      expect(options.length).toBeGreaterThan(0);
      const file = readLabelsFile();
      const areaLabels = new Set(file.groups.find((group) => group.name === "area")!.labels.map((label) => label.name));
      expect(options.filter((option) => !areaLabels.has(file.mapping[option] ?? ""))).toEqual([]);
    });
  }

  test("the bug form's Impact options are exactly the ones mapped to a priority", () => {
    const options = dropdownOptions("bug.yml", "impact");
    expect(options.length).toBeGreaterThan(0);
    expect(Object.keys(readLabelsFile().priority!.answers).sort()).toEqual([...options].sort());
  });
});

describe("--sync with a stubbed gh", () => {
  const file = parseLabelsFile(SMALL);

  test("creates what is missing, edits what differs, and leaves extras without --prune", () => {
    const { gh, calls } = stubGh([
      { name: "type/bug", color: "D73A4A", description: "Something isn't working" },
      { name: "type/docs", color: "000000", description: "Docs only" },
      { name: "wontfix", color: "ffffff", description: "" },
    ]);
    const result = syncLabels(file, { gh, repo: "owner/repo", prune: false });
    expect(result).toEqual({ created: ["area/web"], edited: ["type/docs"], extra: ["wontfix"], deleted: [] });
    expect(calls).toContainEqual(["label", "create", "area/web", "--repo", "owner/repo", "--color", "5319e7", "--description", "The web page", "--force"]);
    expect(calls.some((args) => args[1] === "create" && args[2] === "type/bug")).toBe(false);
    expect(calls.some((args) => args[1] === "delete")).toBe(false);
  });

  test("deletes the labels the file lacks only with --prune", () => {
    const { gh, calls } = stubGh([{ name: "wontfix", color: "ffffff", description: "" }]);
    const result = syncLabels(file, { gh, repo: "owner/repo", prune: true });
    expect(result.deleted).toEqual(["wontfix"]);
    expect(calls).toContainEqual(["label", "delete", "wontfix", "--repo", "owner/repo", "--yes"]);
  });

  test("main --sync runs against the stub and names the extras", () => {
    const { gh, calls } = stubGh([{ name: "wontfix", color: "ffffff", description: "" }]);
    const lines: string[] = [];
    expect(main(["--sync", "--repo", "owner/repo"], { gh, log: (line) => lines.push(line) })).toBe(0);
    expect(calls.filter((args) => args[1] === "create")).toHaveLength(allLabels(readLabelsFile(LABELS_FILE)).length);
    expect(calls.some((args) => args[1] === "delete")).toBe(false);
    expect(lines.join("\n")).toContain("wontfix (run with --prune to delete them)");
  });

  test("a failing gh call stops the sync with gh's message", () => {
    const gh: Gh = () => ({ status: 1, stdout: "", stderr: "HTTP 401" });
    expect(() => syncLabels(file, { gh, repo: "owner/repo", prune: false })).toThrow("HTTP 401");
  });
});

describe("parseArgs", () => {
  test("takes one mode, and --prune only with --sync", () => {
    expect(parseArgs(["--sync", "--prune"])).toEqual({ mode: "sync", prune: true, repo: "trustmybot/tmb" });
    expect(() => parseArgs(["--write", "--check"])).toThrow("pick one mode");
    expect(() => parseArgs(["--write", "--prune"])).toThrow("--prune goes only with --sync");
    expect(() => parseArgs(["--check", "--force"])).toThrow("unknown argument --force");
  });
});
