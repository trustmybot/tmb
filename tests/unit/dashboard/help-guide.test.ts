// The help button's guides: every page has some, each a name over ordered steps, and each control a
// step names in square brackets is a visible label in that page's source, so a renamed control fails
// here instead of leaving a wrong guide.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript5";
import type { GuideReport } from "./help-guide-render.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const load = (...file: string[]) => import(path.join(WEB, ...file));

type Guide = { name: string; steps: string[] };
type Entry = { intro: string; guides: Guide[] };
const { HELP, stepParts } = (await load("shared", "help-copy.ts")) as { HELP: Record<string, Entry>; stepParts: (step: string) => { text: string; control: boolean }[] };
const { HelpToggletip, GUIDES_OPEN_TOGETHER } = await load("shared", "HelpToggletip.tsx");
const { ISSUE_TABS } = await load("views", "issues", "IssueList.tsx");
const { RUN_FILTERS } = await load("views", "runs", "RunsView.tsx");
const { PRESET_GROUPS } = await load("ui", "rangePicking.ts");
const { modelSummary } = await load("shared", "filters", "modelFilters.ts");

const LIST = ["shared/DataTable.tsx", "shared/filters", "ui/ExpandingSearch.tsx"];
const BACK_LINK = "shared/BackToIssues.tsx";
const MODEL_BUTTON = modelSummary({}) as string;
/** The words a field shows for each value it orders. */
const valueNames = (field: { order: string[]; name: (value: string) => string }) => field.order.map(field.name);

/** Each page's own source and the shared pieces it draws, and the labels its code puts together from data. */
const PAGES: Record<string, { source: string[]; composed?: string[] }> = {
  overview: { source: ["views/overview", "views/insights/OverviewCharts.tsx"] },
  issues: { source: ["views/issues/IssuesView.tsx", "views/issues/IssueList.tsx", "views/issues/issueColumns.tsx", "views/issues/NewIssue.tsx", ...LIST], composed: valueNames(ISSUE_TABS) },
  issue: { source: ["IssuePage", "IssueEditor", "Timeline", "Composer", "Sidebar", "EditableField", "Relationships", "Development"].map((name) => `views/issues/${name}.tsx`) },
  milestones: { source: ["views/milestones", "views/issues/issueColumns.tsx", BACK_LINK] },
  labels: { source: ["views/labels", BACK_LINK] },
  types: { source: ["views/types", "views/labels/LabelGroup.tsx", "views/labels/SaveBar.tsx", "views/labels/ResetToDefaults.tsx", BACK_LINK] },
  tasks: { source: ["views/tasks/TasksView.tsx", "shared/amounts.tsx", ...LIST] },
  task: { source: ["views/tasks/TaskPage.tsx", "views/tasks/TaskSidebar.tsx", "views/tasks/TimelineSection.tsx", "views/tasks/sections.tsx"] },
  runs: { source: ["views/runs", ...LIST], composed: [MODEL_BUTTON, ...valueNames(RUN_FILTERS.find((f: { key: string }) => f.key === "kind"))] },
  insights: { source: ["views/insights", "ui/RangeCalendar.tsx", "ui/charts/ChartCard.tsx", "shared/filters"], composed: [MODEL_BUTTON, ...PRESET_GROUPS] },
  code: { source: ["views/code", "ui/ExpandingSearch.tsx"] },
};

function sources(file: string): string[] {
  const full = path.join(WEB, file);
  return statSync(full).isDirectory() ? readdirSync(full).flatMap((name) => sources(path.join(file, name))) : [full];
}

const LABEL_CONSTANT = /(?:^|_)LABEL$/;
const LABEL_KEYS = new Set(["label", "noneLabel", "name", "header", "heading", "title", "term"]);
/** The keys byMeasure takes a card's title under, for tokens and for amounts. */
const MEASURE_KEYS = new Set(["tokens", "amount"]);
/** The pages' own helpers that take a label as their second argument. */
const LABEL_HELPERS = new Set(["cardLink", "codeList"]);
const LABEL_ATTRIBUTES = new Set(["title", "heading", "caption"]);
const keyOf = (node: ts.PropertyAssignment) => (ts.isIdentifier(node.name) ? node.name.text : "");

/** Whether a string stands where the page shows it: in an element's content, a placeholder, or a label's own field or constant; never in a tooltip, a name only a screen reader reads, or an identifier. */
function isShown(literal: ts.Node): boolean {
  let node = literal;
  while (ts.isConditionalExpression(node.parent) || ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent)) {
    if (ts.isConditionalExpression(node.parent) && node.parent.condition === node) return false;
    node = node.parent;
  }
  const { parent } = node;
  if (ts.isVariableDeclaration(parent)) return ts.isIdentifier(parent.name) && LABEL_CONSTANT.test(parent.name.text);
  if (ts.isCallExpression(parent)) return LABEL_HELPERS.has(parent.expression.getText()) && parent.arguments[1] === node;
  if (ts.isPropertyAssignment(parent)) {
    const key = keyOf(parent);
    if (MEASURE_KEYS.has(key)) return ts.isCallExpression(parent.parent.parent) && parent.parent.parent.expression.getText() === "byMeasure";
    const isColumnTooltip = key === "title" && parent.parent.properties.some((p) => ts.isPropertyAssignment(p) && keyOf(p) === "header");
    return LABEL_KEYS.has(key) && !isColumnTooltip;
  }
  const holder = ts.isJsxExpression(parent) ? parent.parent : parent;
  if (!ts.isJsxAttribute(holder)) return ts.isJsxExpression(parent);
  const attribute = holder.name.getText();
  const isComponent = /^[A-Z]/.test(holder.parent.parent.tagName.getText());
  return attribute === "placeholder" || (isComponent && LABEL_ATTRIBUTES.has(attribute));
}

function visibleLabels(text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) found.push(node.text.trim());
    else if (ts.isStringLiteral(node) && isShown(node)) found.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("page.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return found;
}

const labelsOf = (page: string) =>
  new Set([...PAGES[page]!.source.flatMap(sources).flatMap((file) => visibleLabels(readFileSync(file, "utf8"))), ...(PAGES[page]!.composed ?? [])]);

const namedIn = (steps: string[]) => steps.flatMap(stepParts).filter((part) => part.control).map((part) => part.text);

describe("the guides' copy", () => {
  test("every page with a help button has guides, and each guide has a name and steps", () => {
    expect(Object.keys(HELP).sort()).toEqual(Object.keys(PAGES).sort());
    for (const [page, { intro, guides }] of Object.entries(HELP)) {
      expect({ page, sentences: intro.split(/[.!?](?:\s|$)/).filter(Boolean).length }).toEqual({ page, sentences: 1 });
      expect(guides.length).toBeGreaterThan(0);
      expect(new Set(guides.map((g) => g.name)).size).toBe(guides.length);
      for (const { name, steps } of guides) expect({ page, name, named: name !== "", steps: steps.length > 0 }).toEqual({ page, name, named: true, steps: true });
    }
  });

  test.each(Object.keys(HELP))("on %s, every control a step names is a visible label in the page's source", (page) => {
    const labels = labelsOf(page);
    const named = HELP[page]!.guides.flatMap((guide) => namedIn(guide.steps).map((control) => ({ guide: guide.name, control })));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter(({ control }) => !labels.has(control))).toEqual([]);
  });

  test("every bracket in a step is one closed pair around a name", () => {
    for (const step of Object.values(HELP).flatMap(({ guides }) => guides.flatMap((guide) => guide.steps))) {
      expect({ step, stray: stepParts(step).some(({ text }) => /[[\]]/.test(text)) }).toEqual({ step, stray: false });
    }
  });

  test("no step tells a control by its colour", () => {
    const text = Object.values(HELP).flatMap(({ intro, guides }) => [intro, ...guides.flatMap((guide) => [guide.name, ...guide.steps])]).join(" ");
    expect(text).not.toMatch(/\b(?:colou?r(?:ed)?|green|red|teal|blue|yellow|orange|purple|gr[ea]y|shade)\b/i);
  });
});

describe("what counts as a visible label", () => {
  test("an element's text, a placeholder, a label's field, a component's title and a label constant do", () => {
    const page = `const RETRY_LABEL = 'Retry'; const f = { label: 'Status', key: 'status' };
      <Button>New issue</Button>; <b>{open ? 'Write' : 'Preview'}</b>; <input placeholder="Find" />; <Section title="Spec" />;
      <Card title={byMeasure(m, { tokens: 'By label', amount: 'Cost' })} />;`;
    expect(visibleLabels(page).filter(Boolean).sort()).toEqual(["By label", "Cost", "Find", "New issue", "Preview", "Retry", "Spec", "Status", "Write"]);
  });

  test("a comment, a tooltip, a screen reader's name, a class, a key and a compared value do not", () => {
    const page = `// Old name
      const kind = 'Kind'; const c = { header: 'Tasks', title: 'Tooltip', key: 'Key' };
      <button aria-label="Hidden" title="Tip" className="Class">{tab === 'Compared' ? 'Shown' : null}</button>;`;
    expect(visibleLabels(page).filter(Boolean).sort()).toEqual(["Shown", "Tasks"]);
  });
});

describe("the open guide", () => {
  const html = (guides: Guide[]) => renderToStaticMarkup(createElement(HelpToggletip, { page: "Page", help: { intro: "What it is.", guides }, defaultOpen: true }));
  const guides = (count: number): Guide[] => Array.from({ length: count }, (_, i) => ({ name: `Guide ${i}`, steps: ["Press [Save & go].", "Read it."] }));

  test("draws each guide's steps as an ordered list under its name, with a control's name set apart and no brackets", () => {
    const drawn = html(guides(1));
    expect(drawn).toMatch(/<h3[^>]*>Guide 0<\/h3>/);
    expect(drawn).toMatch(/<ol[^>]*><li>Press <strong>Save &amp; go<\/strong>\.<\/li><li>Read it\.<\/li><\/ol>/);
  });

  test("shows every guide while there are few, and folds them past that", () => {
    const few = html(guides(GUIDES_OPEN_TOGETHER));
    expect(few.match(/<ol/g)).toHaveLength(GUIDES_OPEN_TOGETHER);
    expect(few).not.toContain('hidden=""');
    const many = html(guides(GUIDES_OPEN_TOGETHER + 1));
    expect(many.match(/hidden=""/g)).toHaveLength(GUIDES_OPEN_TOGETHER);
  });

  test("a term's help has a sentence and no guide", () => {
    const drawn = renderToStaticMarkup(createElement(HelpToggletip, { term: true, page: "Symbols", help: { intro: "What it counts." } }));
    expect(drawn).toContain("What it counts.");
    expect(drawn).not.toContain("<ol");
  });
});

describe("folded guides", () => {
  let report: GuideReport;
  beforeAll(async () => {
    const proc = Bun.spawn(["bun", path.join(import.meta.dir, "help-guide-render.ts")], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`help-guide-render.ts exited ${code}: ${err}`);
    report = JSON.parse(out) as GuideReport;
  });

  test("the first is open at first, and opening another closes it", () => {
    expect(report.atFirst).toEqual([0]);
    expect(report.afterThird).toEqual([2]);
  });

  test("pressing the open one folds it", () => {
    expect(report.afterThirdAgain).toEqual([]);
  });

  test("a press inside the panel keeps it open once the pointer leaves, and Escape closes it", () => {
    expect(report.openAfterLeaving).toBe(true);
    expect(report.openAfterEscape).toBe(false);
  });

  test("stays open while the user presses and focuses other parts of the page", () => {
    expect(report.openAfterPressElsewhere).toBe(true);
    expect(report.openAfterFocusElsewhere).toBe(true);
  });

  test("leaves an Escape that a menu or a field took to that menu or field", () => {
    expect(report.openAfterEscapeTakenByAField).toBe(true);
  });

  test("its button opens it and closes it", () => {
    expect(report.openAfterButton).toEqual([true, false]);
  });

  test("stays open as a filter changes the address, and closes on going to another page", () => {
    expect(report.page).toEqual({ onIssues: true, afterFilter: true, afterPageChange: false });
  });

  test("a term's help still closes on a press elsewhere", () => {
    expect(report.termOpenAfterPressElsewhere).toBe(false);
  });
});

test.each(["tasks", "task"])("the %s guide on what a task used says a branch review is counted in each task of its branch", (page) => {
  const steps = HELP[page]!.guides.find(({ name }) => /used$/.test(name))!.steps.join(" ");
  expect(steps).toContain("the reviews of its whole feature branch");
  expect(steps).toContain("A branch review is counted in each task of its branch");
  expect(steps).not.toMatch(/not added in|alone/);
});
