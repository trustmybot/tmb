// The product tours: every page has a short list of steps, each pointing at a control its source holds
// and naming in square brackets only labels that source shows, so a renamed or removed control fails here
// instead of leaving a wrong step. Then a tour run in a page, and where its popover stands.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript5";
import type { TourReport } from "./product-tour-render.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const load = (...file: string[]) => import(path.join(WEB, ...file));
const read = (...file: string[]) => readFileSync(path.join(WEB, ...file), "utf8");

type Step = { target: string; title: string; text: string };
const { HELP, stepParts, tourAt } = (await load("shared", "help-copy.ts")) as { HELP: Record<string, Step[]>; stepParts: (step: string) => { text: string; control: boolean }[]; tourAt: (tab: string, id?: string) => Step[] | null };
const { placePopover, POPOVER_EDGE, POPOVER_GAP } = await load("ui", "tourPlacement.ts");
const { TRAJECTORY_PAGE_NAME, PAGE_NAME } = await load("shared", "help-copy.ts");
const { MANAGE_LABEL, MANAGED_PAGES } = await load("views", "issues", "ManageMenu.tsx");
const { ISSUE_TABS } = await load("views", "issues", "IssueList.tsx");
const { RUN_TABS } = await load("views", "runs", "RunsView.tsx");
const { PULL_REQUEST_FILTERS } = await load("views", "pulls", "PullRequestsView.tsx");
const { MESSAGE_FILTERS } = await load("views", "messages", "index.ts");
const { PRESET_GROUPS } = await load("ui", "rangePicking.ts");
const { MAX_PERIODS } = await load("views", "insights", "period.ts");
const { modelSummary } = await load("shared", "filters", "modelFilters.ts");

const LIST = ["shared/DataTable.tsx", "shared/filters", "ui/ExpandingSearch.tsx"];
/** The container an issue's, a task's and a pull request's page share. */
const CONTAINER = "views/tasks/Section.tsx";
const SIDE_NAV = "ui/SideNav.tsx";
const TRAJECTORY_NAMES = Object.values(TRAJECTORY_PAGE_NAME) as string[];
const MANAGED_NAMES = MANAGED_PAGES.map(({ page }: { page: string }) => PAGE_NAME[page]) as string[];
const MODEL_BUTTON = modelSummary({}) as string;
/** The words a field shows for each value it orders. */
const valueNames = (field: { order: string[]; name: (value: string) => string }) => field.order.map(field.name);

/** Each page's own source and the shared pieces it draws, and the labels its code puts together from data. */
const PAGES: Record<string, { source: string[]; composed?: string[] }> = {
  overview: { source: ["ui/ThemeMenu.tsx", "ui/Dock.tsx", "views/overview", "views/insights/OverviewCards.tsx"] },
  live: { source: ["views/live"] },
  issues: { source: ["views/issues/ManageMenu.tsx", "views/manage", SIDE_NAV, "views/issues/IssuesView.tsx", "views/issues/IssueList.tsx", "shared/rows", "views/issues/issueRow.tsx", "views/issues/issueColumns.tsx", "views/issues/NewIssue.tsx", ...LIST], composed: [...TRAJECTORY_NAMES, ...MANAGED_NAMES, ...valueNames(ISSUE_TABS)] },
  issue: { source: ["IssuePage", "IssueEditor", "Comments", "Composer", "Sidebar", "ChoiceField", "Relationships", "Development", "Section", "remote"].map((name) => `views/issues/${name}.tsx`).concat(CONTAINER, "views/tasks/TasksSection.tsx"), composed: [TRAJECTORY_PAGE_NAME.runs] },
  pulls: { source: ["views/pulls/PullRequestsView.tsx", SIDE_NAV, ...LIST], composed: [...TRAJECTORY_NAMES, ...valueNames(PULL_REQUEST_FILTERS.find((f: { key: string }) => f.key === "linked_to"))] },
  pull: { source: ["views/pulls/PullRequestView.tsx", "views/issues/Section.tsx", CONTAINER, "views/tasks/TasksSection.tsx"], composed: [TRAJECTORY_PAGE_NAME.runs] },
  tasks: { source: ["views/tasks/TasksView.tsx", "views/tasks/taskRow.tsx", "shared/rows", SIDE_NAV, ...LIST], composed: TRAJECTORY_NAMES },
  task: { source: ["views/tasks/TaskPage.tsx", "views/tasks/TaskSidebar.tsx", "views/tasks/TimelineSection.tsx", "views/tasks/sections.tsx", CONTAINER], composed: [TRAJECTORY_PAGE_NAME.runs] },
  runs: { source: ["views/runs", "shared/rows", SIDE_NAV, ...LIST], composed: [...TRAJECTORY_NAMES, MODEL_BUTTON, ...valueNames(RUN_TABS)] },
  messages: { source: ["views/messages", ...LIST], composed: [...valueNames(MESSAGE_FILTERS.find((f: { key: string }) => f.key === "state"))] },
  insights: { source: ["ui/ThemeMenu.tsx", "ui/Dock.tsx", "ui/SideNav.tsx", "ui/SettingsMenu.tsx", "views/insights", "ui/RangeCalendar.tsx", "ui/charts/ChartCard.tsx", "shared/filters"], composed: [MODEL_BUTTON, ...PRESET_GROUPS] },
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

/**
 * The `data-tour` values a source writes out, and those it puts together as a fixed start and a value of its
 * own: `section-${title}` with a title given elsewhere.
 */
function tourTargets(files: string[]): (target: string) => boolean {
  const written = new Set<string>();
  const starts: string[] = [];
  const literals = new Set<string>();
  const inAttribute = (node: ts.Node): void => {
    if (ts.isStringLiteral(node)) written.add(node.text);
    else if (ts.isTemplateExpression(node)) starts.push(node.head.text);
    ts.forEachChild(node, inAttribute);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && node.name.getText() === "data-tour") {
      if (node.initializer) inAttribute(node.initializer);
      return;
    }
    if (ts.isStringLiteral(node)) literals.add(node.text);
    ts.forEachChild(node, visit);
  };
  for (const file of files) visit(ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return (target) => written.has(target) || starts.some((start) => target.startsWith(start) && literals.has(target.slice(start.length)));
}

const sentencesIn = (text: string) => text.split(/[.!?](?:\s|$)/).filter(Boolean).length;
const MOST_STEPS = 5;
const textsOf = (page: string) => HELP[page]!.map(({ text }) => text);
const ALL_STEPS = Object.values(HELP).flat();

describe("the product tours' steps", () => {
  test("every page with a help button has a short list of steps, each with a title and a sentence or two", () => {
    expect(Object.keys(HELP).sort()).toEqual(Object.keys(PAGES).sort());
    for (const [page, steps] of Object.entries(HELP)) {
      expect({ page, short: steps.length > 0 && steps.length <= MOST_STEPS }).toEqual({ page, short: true });
      expect({ page, long: steps.filter(({ text }) => sentencesIn(text) > 2) }).toEqual({ page, long: [] });
      expect({ page, untitled: steps.filter(({ title }) => title.trim() === "" || title.length > 32) }).toEqual({ page, untitled: [] });
    }
  });

  test.each(Object.keys(HELP))("on %s, every step points at a control in the page's source", (page) => {
    const isWritten = tourTargets(PAGES[page]!.source.flatMap(sources));
    expect(HELP[page]!.map(({ target }) => target).filter((target) => !isWritten(target))).toEqual([]);
  });

  test("a control the source does not hold is found missing", () => {
    const isWritten = tourTargets(sources("views/tasks/Section.tsx"));
    expect(["section-Spec", "task-tokens"].filter(isWritten)).toEqual([]);
  });

  test("on Insights the steps are the two docks, the period calendar, comparing periods, and the Model and Measure menus", () => {
    const steps = textsOf("insights");
    const topics = [/left edge/, /bottom edge.*\[Docks\].*both docks/, /calendar.*presets/, new RegExp(`compare up to ${MAX_PERIODS} periods.*outside a marked range`), /Model menu.*vendor.*\[Amount\]/];
    expect(HELP["insights"]!.map(({ target }) => target)).toEqual(["sections-dock", "page-dock", "menu-Period", "period-line", "menu-Model"]);
    expect(steps).toHaveLength(topics.length);
    topics.forEach((topic, at) => expect(steps[at]).toMatch(topic));
    expect(steps.join(" ")).not.toMatch(/first day|last day|shorten|clear|\bcross\b|\[Save\]/i);
  });

  test.each(Object.keys(TRAJECTORY_PAGE_NAME))("on %s, one step points at the side navigation and names the other Trajectory pages", (page) => {
    const steps = HELP[page]!.filter(({ target }) => target === "sections-dock");
    expect(steps).toHaveLength(1);
    const named = stepParts(steps[0]!.text).filter((part) => part.control).map((part) => part.text);
    expect(named).toEqual(TRAJECTORY_NAMES.filter((name) => name !== TRAJECTORY_PAGE_NAME[page]));
    expect(steps[0]!.text).toMatch(/side navigation.*hidden.*left edge/);
    expect(HELP[page]!.length).toBeLessThanOrEqual(MOST_STEPS);
  });

  test("on Issues, the tabs' step points into the list's own header", () => {
    const [step] = HELP["issues"]!;
    expect(step!.target).toBe("issue-tabs");
    const list = readFileSync(path.join(WEB, "views/issues/IssueList.tsx"), "utf8");
    expect(list).toMatch(/<ListHeader[^]*tabs=\{<SegmentedControl data-tour="issue-tabs"/);
  });

  test("the tours of Issues, Tasks and Runs & Gates say what the head's checkbox does in place of a pin button", () => {
    const targets = (page: string) => HELP[page]!.map(({ target }) => target);
    expect(targets("issues")).toContain("select-issues");
    expect(targets("issues")).not.toContain("pin");
    expect(HELP["issues"]!.find(({ target }) => target === "select-issues")!.text).toMatch(/change or pin them together/);
    expect(targets("tasks")).toContain("select-tasks");
    expect(targets("tasks")).not.toContain("pin");
    expect(HELP["tasks"]!.find(({ target }) => target === "select-tasks")!.text).toMatch(/pin or unpin them together/);
    expect(targets("runs")).toContain("select-runs");
    expect(targets("runs")).not.toContain("pin");
    expect(HELP["runs"]!.find(({ target }) => target === "select-runs")!.text).toMatch(/pin or unpin them together/);
  });

  test("on Issues, one step points at the Manage button and says it opens Milestones, Labels, Types and Sync in a drawer", () => {
    const steps = HELP["issues"]!.filter(({ target }) => target === "manage-issues");
    expect(steps).toHaveLength(1);
    expect(stepParts(steps[0]!.text).filter((part) => part.control).map((part) => part.text)).toEqual([MANAGE_LABEL, "Milestones", "Labels", "Types", "Sync"]);
    expect(steps[0]!.text).toMatch(/drawer/);
    expect(steps[0]!.text).not.toMatch(/menu/);
    expect(tourTargets(sources("views/issues/ManageMenu.tsx"))("manage-issues")).toBe(true);
    expect(HELP["issues"]!.length).toBeLessThanOrEqual(MOST_STEPS);
  });

  test("the Code Graph's tour explains an area and a concept in the words of the page's legend", async () => {
    const { AREA_MEANING, CONCEPT_MEANING } = await load("shared", "help-copy.ts");
    const step = HELP["code"]!.find(({ target }) => target === "code-graph")!.text;
    const inSentence = (meaning: string) => meaning.replace(/^./, (first) => first.toLowerCase()).slice(0, -1);
    expect(step).toContain(`areas, each ${inSentence(AREA_MEANING as string)}`);
    expect(step).toContain(`concepts, each ${inSentence(CONCEPT_MEANING as string)}`);
  });

  test("the Code Graph's tour names the graph it opens on and the one a file or a function opens", () => {
    const namedAt = (at: string) => stepParts(HELP["code"]!.find(({ target }) => target === at)!.text).filter((part) => part.control).map((part) => part.text);
    expect(namedAt("code-graph")).toContain("Area Graph");
    expect(namedAt("graph-path")).toEqual(["Code Graph", "Dependency Graph"]);
  });

  test("no step explains a common pattern: creating, searching, sorting or clearing filters", () => {
    const steps = ALL_STEPS.map(({ text }) => text).join(" ");
    expect(steps).not.toMatch(/\[(?:New issue|Create issue|Search|Clear filters|Cancel|Add a label|Add a type)\]|\bsort\b|column name/i);
  });

  test.each(Object.keys(HELP))("on %s, every control a step names is a visible label in the page's source", (page) => {
    const labels = labelsOf(page);
    const named = textsOf(page).flatMap(stepParts).filter((part) => part.control).map((part) => part.text);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((control) => !labels.has(control))).toEqual([]);
  });

  test("every bracket in a step is one closed pair around a name", () => {
    for (const { text: step } of ALL_STEPS) {
      expect({ step, stray: stepParts(step).some(({ text }) => /[[\]]/.test(text)) }).toEqual({ step, stray: false });
    }
  });

  test("Milestones, Labels, Types and Sync have no tour: their addresses hold the Issues tour under the Manage drawer, and one milestone's page holds none", () => {
    const managed = MANAGED_PAGES.map(({ page }: { page: string }) => page) as string[];
    expect(managed.filter((page) => page in HELP)).toEqual([]);
    for (const page of managed) expect(tourAt(page)).toBe(HELP["issues"]!);
    expect(tourAt("milestones", "01M")).toBeNull();
    expect(tourAt("issues")).toBe(HELP["issues"]!);
    expect(tourAt("issues", "01M")).toBe(HELP["issue"]!);
    expect(tourAt("nowhere")).toBe(HELP["overview"]!);
    const targets = sources("views").flatMap((file) => [...readFileSync(file, "utf8").matchAll(/data-tour="([^"{]+)"/g)].map(([, target]) => target));
    expect(targets.filter((target) => ["milestones", "new-milestone", "entry-buttons", "graph-label", "reset-defaults"].includes(target!))).toEqual([]);
    expect(read("App.tsx")).toContain("help={tour && <PageHelp key={help} steps={tour} />}");
  });

  test("no step tells a control by its colour", () => {
    const text = ALL_STEPS.flatMap((step) => [step.title, step.text]).join(" ");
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

describe("a product tour in a page", () => {
  let report: TourReport;
  beforeAll(async () => {
    const proc = Bun.spawn(["bun", path.join(import.meta.dir, "product-tour-render.ts")], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new Error(`product-tour-render.ts exited ${code}: ${err}`);
    report = JSON.parse(out) as TourReport;
  });
  const at = (moment: string) => report.moments[moment];

  test("opens only from the ? button, at its first step, as a modal dialog with the focus on Next", () => {
    expect(at("before")).toBeNull();
    expect(at("started")).toMatchObject({ title: "Sections", position: "Step 1 of 4", buttons: ["Close", "Back", "Next"], focus: "Next", modal: "true" });
  });

  test("cuts out the control the step points at, with a margin on each side", () => {
    expect(at("started")!.cutout).toEqual({ left: "4px", top: "194px", width: "112px", height: "412px" });
  });

  test("sets a control's name apart in the text, without its brackets", () => {
    expect(at("next")).toMatchObject({ text: "Press Save to keep it.", strong: ["Save"] });
  });

  test("skips a step whose control is absent or not shown, and counts it in no position", () => {
    expect([at("started"), at("next"), at("right arrow"), at("last")].map((m) => `${m!.title}: ${m!.position}`)).toEqual(["Sections: Step 1 of 4", "Middle: Step 2 of 4", "Pages: Step 3 of 4", "Last: Step 4 of 4"]);
  });

  test("keeps a hidden dock out only while a step points at it", () => {
    expect(at("before the docks")).toBeNull();
    expect(["started", "next", "right arrow", "last"].map((m) => at(m)!.docksOut)).toEqual([["left"], [], ["bottom"], []]);
    expect(report.docksOutAfterEscape).toEqual([]);
  });

  test("scrolls a control that is out of the window into view, and leaves one already in it and a dock alone", () => {
    expect(report.scrolledTo).toEqual(["last"]);
  });

  test("moves back with the left arrow, which stops at the first step as the right one does at the last", () => {
    expect(at("left arrow")).toMatchObject({ title: "Pages" });
    expect(at("left arrow at the first step")).toMatchObject({ title: "Sections" });
    expect(at("right arrow at the last step")).toMatchObject({ title: "Last" });
  });

  test("ends its last step with Done, which closes it and returns the focus to the ? button", () => {
    expect(at("last")!.buttons).toEqual(["Close", "Back", "Done"]);
    expect(at("done")).toBeNull();
    expect(report.focusAfter["done"]).toBe("Start the tour of this page");
  });

  test.each(["Escape", "Close", "the dimmed area"])("closes on %s, and the focus returns to the ? button", (way) => {
    expect(at(way)).toBeNull();
    expect(report.focusAfter[way]).toBe("Start the tour of this page");
  });

  test("stays open on a press inside the popover or on the control cut out", () => {
    expect(at("press inside")).toMatchObject({ title: "Sections" });
  });

  test("keeps the keyboard focus inside the popover", () => {
    expect(report.tabbed).toEqual(["Close", "Back", "Next", "Close", "Next"]);
    expect(report.focusAfterFocusElsewhere).toBe("Next");
  });

  test("follows its control as it moves, and goes on when it leaves the page", () => {
    expect(at("moved")!.cutout.top).toBe("294px");
    expect(at("control gone")).toMatchObject({ title: "Pages", position: "Step 2 of 3" });
  });

  test("on a page that shows none of its controls, says so at the ? button", () => {
    expect(at("nothing to show")).toMatchObject({ title: "Nothing to show yet", position: "Step 1 of 1", buttons: ["Close", "Back", "Done"] });
  });

  test("stays open as a filter changes the address, and closes on going to another page", () => {
    expect(report.page).toEqual({ onIssues: true, afterFilter: true, afterPageChange: false });
  });

  test("a word's own help on a card still closes on a press elsewhere", () => {
    expect(report.termOpen).toEqual({ onClick: true, afterPressElsewhere: false });
  });

  test("a word that is its own help shows it on hover, on focus and on a tap, and hides it after each", () => {
    expect(report.wordOpen).toEqual({ atFirst: false, onHover: true, afterHover: false, onFocus: true, afterEscape: false, onTap: true, afterTapElsewhere: false });
  });
});

describe("where the popover stands", () => {
  const POPOVER = { width: 400, height: 170 };
  const VIEWS = [{ width: 1512, height: 860 }, { width: 2560, height: 1300 }, { width: 375, height: 700 }];

  test.each(VIEWS)("in a window $width px wide, it never leaves the window", (view) => {
    const popover = { ...POPOVER, width: Math.min(POPOVER.width, view.width - 2 * POPOVER_EDGE) };
    for (const width of [40, 300, view.width, view.width * 2]) {
      for (const height of [40, 400, view.height * 3]) {
        for (let left = -100; left <= view.width; left += 90) {
          for (let top = -100; top <= view.height; top += 90) {
            const at = placePopover({ left, top, width, height }, popover, view);
            const whole = at.left >= POPOVER_EDGE && at.top >= POPOVER_EDGE && at.left + popover.width <= view.width - POPOVER_EDGE && at.top + popover.height <= view.height - POPOVER_EDGE;
            if (!whole) throw new Error(`outside: ${JSON.stringify({ left, top, width, height, at })}`);
          }
        }
      }
    }
  });

  test.each(VIEWS.slice(0, 2))("in a window $width px wide, it stands on the side with room, clear of the control", (view) => {
    const side = (cutout: object) => placePopover(cutout, POPOVER, view).side;
    expect(side({ left: 60, top: 80, width: 200, height: 48 })).toBe("below");
    expect(side({ left: view.width / 2 - 300, top: view.height - 90, width: 600, height: 80 })).toBe("above");
    expect(side({ left: 8, top: 150, width: 100, height: 500 })).toBe("right");
    expect(side({ left: view.width - 110, top: 150, width: 100, height: 500 })).toBe("left");
    expect(placePopover({ left: 600, top: 80, width: 200, height: 48 }, POPOVER, view)).toEqual({ side: "below", left: 500, top: 128 + POPOVER_GAP });
  });
});

test.each(["tasks", "task"])("the %s step on what a task used says a review of several tasks is counted in each", (page) => {
  const step = textsOf(page).find((text) => /add up the agent runs/.test(text));
  expect(step).toContain("every review that covered it");
  expect(step).toContain("what the planner used is not in them");
  expect(step).toContain("A review covering several tasks is counted in each of them");
  expect(step).not.toMatch(/branch/);
  expect(step).not.toMatch(/not added in|alone/);
});

test("no step on the pages that tell delivery by pull request names a feature branch", () => {
  for (const page of ["overview", "live", "issues", "issue", "pulls", "pull", "tasks", "task", "runs"]) for (const text of textsOf(page)) expect(text).not.toMatch(/feature branch|branch review/i);
});
