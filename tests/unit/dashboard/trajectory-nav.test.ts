// The Trajectory pages: one bottom navigation entry for Issues, Pull Requests, Tasks and Runs & Gates,
// a side navigation that lists the four on each of them, and the entry's memory of the page last used.
import { afterEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { App, TABS } = await import(path.join(WEB, "App.tsx"));
const { TrajectoryArea, TRAJECTORY_PAGES, TRAJECTORY_TAB, trajectoryPageOf, lastTrajectoryPage, rememberTrajectoryPage } = await import(path.join(WEB, "shared", "index.ts"));

const PAGES = ["issues", "pulls", "tasks", "runs"];
const NAMES = ["Issues", "Pull Requests", "Tasks", "Runs & Gates"];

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
  setSystemTime();
  delete globals.window;
});

describe("the bottom navigation", () => {
  test("has one Trajectory entry and none of the four pages", () => {
    const entries = TABS.map(([key, label]: readonly [string, string]) => [key, label]);
    expect(entries).toContainEqual([TRAJECTORY_TAB, "Trajectory"]);
    expect(entries.filter(([key, label]: string[]) => PAGES.includes(key!) || NAMES.includes(label!))).toEqual([]);
    expect(entries.map(([key]: string[]) => key)).toEqual(["overview", "live", "insights", TRAJECTORY_TAB, "code"]);
  });

  test.each(["#/messages", "#/messages/01M"])("opens at %s what an unknown address opens, with Overview lit and no Trajectory navigation", (hash) => {
    withStorage({ "tmb-trajectory-page": "messages" });
    setSystemTime(new Date("2026-12-31T12:00:00Z"));
    const drawnAt = (at: string): string => {
      (globals.window as { location: { hash: string } }).location.hash = at;
      return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(App)));
    };
    const html = drawnAt(hash);
    expect(html).toBe(drawnAt(hash.replace("messages", "no-such-page")));
    const entries = links(/<nav aria-label="Pages".*?<\/nav>/s.exec(html)![0]);
    expect(entries.filter(({ current }) => current).map(({ href, name }) => [href, name])).toEqual([["#/overview", "Overview"]]);
    expect(entries.find(({ name }) => name === "Trajectory")!.href).toBe("#/issues");
    expect(html).not.toContain("Trajectory pages");
  });

  test.each(["issues", "milestones", "labels", "types", "sync", "trace", "pulls", "tasks", "runs"])("counts %s and its sub-pages as a Trajectory page", (tab) => {
    expect(PAGES).toContain(trajectoryPageOf(tab));
  });

  test("counts the Issues sub-pages as Issues, and no other page as a Trajectory page", () => {
    expect(["milestones", "labels", "types", "sync", "trace"].map(trajectoryPageOf)).toEqual(Array(5).fill("issues"));
    expect(["overview", "live", "insights", "code", "trajectory", "toString", ""].map(trajectoryPageOf)).toEqual(Array(7).fill(undefined));
  });
});

describe("the Trajectory side navigation", () => {
  const render = (page: string, nested?: object) => {
    withStorage({});
    return links(renderToStaticMarkup(createElement(TrajectoryArea, { page, nested }, "content")));
  };

  test("has one definition of the four pages, in order, each with its icon", () => {
    expect(TRAJECTORY_PAGES.map(({ key, label }: { key: string; label: string }) => [key, label])).toEqual(PAGES.map((key, i) => [key, NAMES[i]!]));
    expect(TRAJECTORY_PAGES.every(({ icon }: { icon: unknown }) => icon)).toBe(true);
  });

  test.each(PAGES)("on %s, lists all four at their addresses with icons and marks only the current one", (page) => {
    const found = render(page);
    expect(found.map(({ href, name }) => [href, name])).toEqual(PAGES.map((key, i) => [`#/${key}`, NAMES[i]!]));
    expect(found.every(({ hasIcon }) => hasIcon)).toBe(true);
    expect(found.filter(({ current }) => current).map(({ href }) => href)).toEqual([`#/${page}`]);
  });

  test("lists only the four on a page under Issues, whatever else it is handed", () => {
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
    for (const stored of ["overview", "messages"]) {
      withStorage({ "tmb-trajectory-page": stored });
      expect(lastTrajectoryPage()).toBe("issues");
    }
    withStorage({}, true);
    expect(() => rememberTrajectoryPage("tasks")).not.toThrow();
    expect(lastTrajectoryPage()).toBe("issues");
  });
});
