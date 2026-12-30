// The dashboard's menus: a wheel picker for one choice among plain names, else rows with a checkbox where several values can be chosen, a check mark where one can,
// and one place in the theme's stylesheet for the spacing of all of them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SKIN = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
const load = (...file: string[]) => import(path.join(WEB, ...file));

/** Each row's mark, in order: its kind, what it says is held, and the icon drawn in it. */
function marksOf(html: string): string[] {
  const rows = html.match(/<button[^>]*class="[^"]*tmb-menu-row[\s\S]*?<\/button>/g) ?? [];
  return rows.map((row) => {
    const [, attributes, inner] = /<span ([^>]*data-menu-mark[^>]*)>([\s\S]*?)<\/span>/.exec(row)!;
    expect(attributes).toContain('aria-hidden="true"');
    expect(attributes).toContain("tmb-menu-mark");
    const kind = /data-menu-mark="(\w+)"/.exec(attributes!)![1];
    expect(attributes!.includes("tmb-select-box")).toBe(kind === "checkbox");
    return [kind, /data-held="(\w+)"/.exec(attributes!)![1], /octicon-(\w+)/.exec(inner!)?.[1]].filter(Boolean).join(" ");
  });
}

const CHOSEN = "check all check";
const NOT_CHOSEN = "check none";
const FILLED = "checkbox all";
const HOLLOW = "checkbox none";
const Icon = () => null;
const nothing = () => {};

const opens = (html: string) => /aria-haspopup="(\w+)"/.exec(html)?.[1];
const WHEEL = "dialog";
const LIST = "menu";

describe("the options decide what a menu opens", () => {
  const plain = [{ value: "a", name: "A" }, { value: "b", name: "B" }];
  const described = [plain[0]!, { ...plain[1]!, hint: "Why B" }];

  test("a wheel picker for one choice among plain names, a list where an option is described or several can be chosen", async () => {
    const { opensWheel } = await load("ui", "index.ts");
    expect([opensWheel(plain), opensWheel([]), opensWheel(described), opensWheel([{ ...plain[0]!, hint: "" }]), opensWheel(plain, true)]).toEqual([true, true, false, false, false]);
  });

  test("in a form field, a filter and a change for several rows, whose list says the description under the name", async () => {
    const { ChoiceMenu } = await load("ui", "index.ts");
    const { FilterMenu } = await load("shared", "filters", "FilterMenu.tsx");
    const { ChangeMenu } = await load("shared", "filters", "ChangeMenu.tsx");
    const field = (options: object[], multi = false) => renderToStaticMarkup(createElement(ChoiceMenu, { label: "Field", options, chosen: ["a"], multi, onChange: nothing }));
    expect([field(plain), field(described), field(plain, true)].map(opens)).toEqual([WHEEL, LIST, LIST]);
    const filter = (multi: boolean) => renderToStaticMarkup(createElement(FilterMenu, { field: { key: "f", label: "Field", icon: Icon, multi }, options: plain, chosen: [], onChange: nothing }));
    expect([filter(false), filter(true)].map(opens)).toEqual([WHEEL, LIST]);
    const change = (choices: object[]) => renderToStaticMarkup(createElement(ChangeMenu, { buttonKey: "k", name: "Change", icon: Icon, choices: choices.map((choice) => ({ ...choice, held: "none" })), disabled: false, startsOpen: false, onOpen: nothing, takes: { pick: nothing } }));
    expect([change(plain), change(described)].map(opens)).toEqual([WHEEL, LIST]);
    for (const html of [field(described), change(described)]) expect(html).toMatch(/<span class="tmb-menu-hint[^"]*">Why B</);
  });
});

describe("a menu's rows are marked by how many values can be chosen", () => {
  const options = [{ value: "a", name: "A" }, { value: "b", name: "B", hint: "" }];

  test("a form field's menu", async () => {
    const { ChoiceMenu } = await load("ui", "index.ts");
    const marks = (multi: boolean) => marksOf(renderToStaticMarkup(createElement(ChoiceMenu, { label: "Field", none: "None", options, chosen: ["b"], multi, onChange: nothing })));
    expect(marks(true)).toEqual([HOLLOW, FILLED]);
    expect(marks(false)).toEqual([NOT_CHOSEN, NOT_CHOSEN, CHOSEN]);
  });

  test("a filter's menu", async () => {
    const { FilterMenu } = await load("shared", "filters", "FilterMenu.tsx");
    const marks = (multi: boolean | "any") => marksOf(renderToStaticMarkup(createElement(FilterMenu, { field: { key: "f", label: "Field", icon: Icon, multi }, options, chosen: ["b"], onChange: nothing })));
    expect(marks(true)).toEqual([HOLLOW, FILLED]);
    expect(marks("any")).toEqual([HOLLOW, FILLED]);
  });

  test("a change's menu, with a dash where only some rows hold the value", async () => {
    const { ChangeMenu } = await load("shared", "filters", "ChangeMenu.tsx");
    const choices = ["all", "some", "none"].map((held) => ({ value: held, name: held, hint: "", held }));
    const html = (takes: object) => renderToStaticMarkup(createElement(ChangeMenu, { buttonKey: "k", name: "Change", icon: Icon, choices, disabled: false, startsOpen: false, onOpen: nothing, takes }));
    expect(marksOf(html({ apply: nothing }))).toEqual([FILLED, "checkbox some", HOLLOW]);
    expect(marksOf(html({ pick: nothing }))).toEqual([CHOSEN, "check some dash", NOT_CHOSEN]);
    expect([...html({ pick: nothing }).matchAll(/aria-checked="(\w+)"/g)].map(([, checked]) => checked)).toEqual(["true", "mixed", "false"]);
  });

  test("a setting's choices", async () => {
    const { ChoiceGroup, ChoicesGroup } = await load("ui", "index.ts");
    const labelled = options.map(({ value, name }) => ({ value, label: name }));
    expect(marksOf(renderToStaticMarkup(createElement(ChoiceGroup, { label: "One", choices: labelled, value: "a", onPick: nothing })))).toEqual([CHOSEN, NOT_CHOSEN]);
    expect(marksOf(renderToStaticMarkup(createElement(ChoicesGroup, { label: "Several", allLabel: "All", choices: labelled, chosen: ["a"], onChange: nothing })))).toEqual([HOLLOW, FILLED, HOLLOW]);
  });
});

test("a form's one-line text field is as tall as its dropdowns, by the stylesheet's one height", async () => {
  const { FIELD } = await load("shared", "index.ts");
  const { ChoiceMenu } = await load("ui", "index.ts");
  expect(FIELD.split(" ")).toContain("tmb-field");
  expect(SKIN).toMatch(/input\.tmb-field \{\s*height: var\(--tmb-ctl-h\);/);
  expect(renderToStaticMarkup(createElement(ChoiceMenu, { label: "Field", options: [], chosen: [], onChange: nothing }))).toContain("h-(--tmb-ctl-h)");
});

describe("the theme's stylesheet alone sets the menus' spacing", () => {
  const SPACING = /(?<![\w-])(?:p[xytrblse]?|gap(?:-[xy])?|space-[xy])-(?:\d|\(|\[|px\b)/;
  const sources = readdirSync(WEB, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => ({ name, text: readFileSync(path.join(WEB, name), "utf8") }));
  const drawn = sources.flatMap(({ name, text }) => text.split("\n").filter((line) => /(?<![\w-])tmb-menu(?:-row|-note|-hint|-count)?(?![\w-])/.test(line)).map((line) => ({ name, line })));

  test("no menu's popover, row or words has a padding or gap of its own", () => {
    expect(drawn.length).toBeGreaterThan(10);
    expect(drawn.filter(({ line }) => SPACING.test(line))).toEqual([]);
    expect(SPACING.test('className="tmb-menu-row px-2.5"')).toBe(true);
  });

  test("every menu and menu row takes the shared classes", () => {
    const tags = (role: string) => sources.flatMap(({ name, text }) => [...text.matchAll(new RegExp(`<(?:div|button)\\b(?:(?!<)[\\s\\S])*?role=${role}(?:(?!<)[\\s\\S])*`, "g"))].map(([tag]) => ({ name, tag })));
    const menus = tags('(?:"menu"|\\{opens\\})');
    const rows = tags('(?:"menuitem\\w*"|\\{role\\})');
    expect(menus.length).toBeGreaterThanOrEqual(5);
    expect(rows.length).toBeGreaterThanOrEqual(7);
    expect(menus.filter(({ tag }) => !/tmb-menu |MENU_POPOVER/.test(tag))).toEqual([]);
    expect(rows.filter(({ tag }) => !tag.includes("tmb-menu-row"))).toEqual([]);
  });

  const CHECK_ROW = '.tmb-menu-row:has(> [data-menu-mark="check"])';
  const ruleOf = (selector: string) => {
    const [, after, ...others] = SKIN.split(`\n  ${selector} {`);
    expect(others).toEqual([]);
    return after?.slice(0, after.indexOf("}"));
  };

  test("a plain row in a check mark list is as tall as a wheel's row, with no gap to the next", () => {
    expect(ruleOf(CHECK_ROW)).toContain("padding-block: calc((var(--tmb-wheel-picker-item) - 1lh) / 2 - var(--tmb-menu-row-border, 0px));");
    expect(ruleOf(".tmb-settings-menu-item")).toContain("border: var(--tmb-menu-row-border) solid");
    expect(ruleOf(`.tmb-menu > .tmb-menu-row + ${CHECK_ROW}`)).toContain("margin-top: 0;");
    expect(ruleOf('.tmb-settings-menu-group:has(> .tmb-menu-row > [data-menu-mark="check"])')).toContain("gap: 0;");
  });

  test("in a check mark list only a row with a hint of its own is taller, and a hint loosens every row of a checkbox list alone", () => {
    expect(ruleOf(`${CHECK_ROW}:has(.tmb-menu-hint)`)).toContain("padding-block: var(--tmb-menu-check-row-hinted-y);");
    expect(ruleOf(`${CHECK_ROW} .tmb-menu-hint`)).toContain("margin-top: var(--tmb-menu-check-row-above-hint);");
    const loosened = [...SKIN.matchAll(/^ *(\.tmb-menu:has\(\.tmb-menu-hint\).*) \{$/gm)].map(([, selector]) => selector);
    expect(loosened).toEqual(['.tmb-menu:has(.tmb-menu-hint) > .tmb-menu-row:has(> [data-menu-mark="checkbox"])']);
  });

  test("skin.css holds each measure once, in rem, and its rules use them", () => {
    const measures = { pad: "0.5", "row-y": "0.5", "row-x": "0.75", "row-gap": "0.5", "hinted-row-y": "0.75", "hinted-row-x": "1", "hinted-row-gap": "0.75", "between-rows": "0.125", "above-hint": "0.375", "check-row-hinted-y": "0.375", "check-row-above-hint": "0.125" };
    for (const [name, rem] of Object.entries(measures)) {
      expect(SKIN.split(`--tmb-menu-${name}: `)).toHaveLength(2);
      expect(SKIN).toContain(`--tmb-menu-${name}: ${rem}rem;`);
      expect(SKIN).toContain(`var(--tmb-menu-${name})`);
    }
  });
});
