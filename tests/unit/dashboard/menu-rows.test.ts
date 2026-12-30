// The rows of the dashboard's menus: a checkbox where several values can be chosen, a check mark where one can,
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

describe("a menu's rows are marked by how many values can be chosen", () => {
  const options = [{ value: "a", name: "A" }, { value: "b", name: "B" }];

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
    expect(marks(false)).toEqual([NOT_CHOSEN, NOT_CHOSEN, CHOSEN]);
  });

  test("a change's menu, with a dash where only some rows hold the value", async () => {
    const { ChangeMenu } = await load("shared", "filters", "ChangeMenu.tsx");
    const choices = ["all", "some", "none"].map((held) => ({ value: held, name: held, held }));
    const html = (takes: object) => renderToStaticMarkup(createElement(ChangeMenu, { buttonKey: "k", name: "Change", icon: Icon, choices, disabled: false, startsOpen: false, onOpen: nothing, takes }));
    expect(marksOf(html({ apply: nothing }))).toEqual([FILLED, "checkbox some", HOLLOW]);
    expect(marksOf(html({ pick: nothing }))).toEqual([CHOSEN, "check some dash", NOT_CHOSEN]);
    expect([...html({ pick: nothing }).matchAll(/aria-checked="(\w+)"/g)].map(([, checked]) => checked)).toEqual(["true", "mixed", "false"]);
  });

  test("the repo menu, the Sort menu and a setting's choices", async () => {
    const { RepoMenu, ChoiceGroup, ChoicesGroup } = await load("ui", "index.ts");
    const { SortMenu } = await load("shared", "filters", "SortMenu.tsx");
    const sorts = ["a", "b"].map((key) => ({ name: key, sort: { key, desc: true } }));
    const labelled = options.map(({ value, name }) => ({ value, label: name }));
    expect(marksOf(renderToStaticMarkup(createElement(RepoMenu, { repos: ["shop"], chosen: "shop", onChoose: nothing })))).toEqual([NOT_CHOSEN, CHOSEN]);
    expect(marksOf(renderToStaticMarkup(createElement(SortMenu, { choices: sorts, sort: sorts[0]!.sort, columns: [], onSort: nothing })))).toEqual([CHOSEN, NOT_CHOSEN]);
    expect(marksOf(renderToStaticMarkup(createElement(ChoiceGroup, { label: "One", choices: labelled, value: "a", onPick: nothing })))).toEqual([CHOSEN, NOT_CHOSEN]);
    expect(marksOf(renderToStaticMarkup(createElement(ChoicesGroup, { label: "Several", allLabel: "All", choices: labelled, chosen: ["a"], onChange: nothing })))).toEqual([HOLLOW, FILLED, HOLLOW]);
  });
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
    expect(menus.length).toBeGreaterThanOrEqual(6);
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(menus.filter(({ tag }) => !/tmb-menu |MENU_POPOVER/.test(tag))).toEqual([]);
    expect(rows.filter(({ tag }) => !tag.includes("tmb-menu-row"))).toEqual([]);
  });

  test("skin.css holds each measure once, in rem, and its rules use them", () => {
    const measures = { pad: "0.5", "row-y": "0.5", "row-x": "0.75", "row-gap": "0.5", "hinted-row-y": "0.75", "hinted-row-x": "1", "hinted-row-gap": "0.75", "between-rows": "0.125", "above-hint": "0.375" };
    for (const [name, rem] of Object.entries(measures)) {
      expect(SKIN.split(`--tmb-menu-${name}: `)).toHaveLength(2);
      expect(SKIN).toContain(`--tmb-menu-${name}: ${rem}rem;`);
      expect(SKIN).toContain(`var(--tmb-menu-${name})`);
    }
  });
});
