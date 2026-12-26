// The Trajectory pages: one bottom navigation entry for Issues, Pull Requests, Tasks, Runs & Gates and Messages,
// a side navigation that lists the five on each of them, and the entry's memory of the page last used.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { TABS } = await import(path.join(WEB, "App.tsx"));
const { TrajectoryArea, TRAJECTORY_PAGES, TRAJECTORY_TAB, trajectoryPageOf, lastTrajectoryPage, rememberTrajectoryPage } = await import(path.join(WEB, "shared", "index.ts"));

const PAGES = ["issues", "pulls", "tasks", "runs", "messages"];
const NAMES = ["Issues", "Pull Requests", "Tasks", "Runs & Gates", "Messages"];

type Link = { href: string; current: boolean; name: string; hasIcon: boolean };
const links = (html: string): Link[] =>
  [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map(([, attrs, inner]) => ({
    href: /href="([^"]*)"/.exec(attrs!)![1]!,
    current: /aria-current="page"/.test(attrs!),
    name: textOf(inner!).replaceAll("&amp;", "&"),
    hasIcon: /<svg[^>]*aria-hidden="true"/.test(inner!),
  }));

const globals = globalThis as { window?: unknown };
const withStorage = (stored: Record<string, string>, refuses = false) => {
  globals.window = {
    location: { hash: "" },
    localStorage: {
      getItem: (key: string) => {
        if (refuses) throw new Error("storage refused");
        return stored[key] ?? null;
      },
      setItem: (key: string, value: string) => {
        if (refuses) throw new Error("storage refused");
        stored[key] = value;
      },
    },
  };
};
afterEach(() => {
  delete globals.window;
});

describe("the bottom navigation", () => {
  test("has one Trajectory entry and none of the five pages", () => {
    const entries = TABS.map(([key, label]: readonly [string, string]) => [key, label]);
    expect(entries).toContainEqual([TRAJECTORY_TAB, "Trajectory"]);
    expect(entries.filter(([key, label]: string[]) => PAGES.includes(key!) || NAMES.includes(label!))).toEqual([]);
    expect(entries.map(([key]: string[]) => key)).toEqual(["overview", "live", "insights", TRAJECTORY_TAB, "code"]);
  });

  test.each(["issues", "milestones", "labels", "types", "pulls", "tasks", "runs", "messages"])("counts %s and its sub-pages as a Trajectory page", (tab) => {
    expect(PAGES).toContain(trajectoryPageOf(tab));
  });

  test("counts the Issues sub-pages as Issues, and no other page as a Trajectory page", () => {
    expect(["milestones", "labels", "types"].map(trajectoryPageOf)).toEqual(["issues", "issues", "issues"]);
    expect(["overview", "live", "insights", "code", "trajectory", "toString", ""].map(trajectoryPageOf)).toEqual(Array(7).fill(undefined));
  });
});

describe("the Trajectory side navigation", () => {
  const render = (page: string, nested?: object) => {
    withStorage({});
    return links(renderToStaticMarkup(createElement(TrajectoryArea, { page, nested }, "content")));
  };

  test("has one definition of the five pages, in order, each with its icon", () => {
    expect(TRAJECTORY_PAGES.map(({ key, label }: { key: string; label: string }) => [key, label])).toEqual(PAGES.map((key, i) => [key, NAMES[i]!]));
    expect(TRAJECTORY_PAGES.every(({ icon }: { icon: unknown }) => icon)).toBe(true);
  });

  test.each(PAGES)("on %s, lists all five at their addresses with icons and marks only the current one", (page) => {
    const found = render(page);
    expect(found.map(({ href, name }) => [href, name])).toEqual(PAGES.map((key, i) => [`#/${key}`, NAMES[i]!]));
    expect(found.every(({ hasIcon }) => hasIcon)).toBe(true);
    expect(found.filter(({ current }) => current).map(({ href }) => href)).toEqual([`#/${page}`]);
  });

  test("lists only the five on a page under Issues, whatever else it is handed", () => {
    const [, , icon] = TABS[0];
    const found = render("issues", { tabs: [["milestones", "Milestones", icon]], active: "milestones", hrefOf: (key: string) => `#/${key}` });
    expect(found.map(({ name }) => name)).toEqual(NAMES);
    expect(found.filter(({ current }) => current).map(({ name }) => name)).toEqual(["Issues"]);
  });
});

describe("the page the Trajectory entry opens", () => {
  test("is Issues the first time", () => {
    withStorage({});
    expect(lastTrajectoryPage()).toBe("issues");
  });

  test.each(PAGES)("is %s once it was the last one used in this browser", (page) => {
    const stored = {};
    withStorage(stored);
    rememberTrajectoryPage(page);
    withStorage(stored);
    expect(lastTrajectoryPage()).toBe(page);
  });

  test("is Issues when what the browser kept names no Trajectory page, or its storage refuses", () => {
    withStorage({ "tmb-trajectory-page": "overview" });
    expect(lastTrajectoryPage()).toBe("issues");
    withStorage({}, true);
    expect(() => rememberTrajectoryPage("tasks")).not.toThrow();
    expect(lastTrajectoryPage()).toBe("issues");
  });
});
