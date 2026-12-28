// The role tile: tmb shows its logo mark, the user Tabler's user-hexagon and the built-in roles their
// Lucide icon, every other name its two letters, and
// the role's name stays in words wherever a tile is shown.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NamedSession } from "../../../src/dashboard/record/index.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SIZES = ["small", "medium"] as const;
const ICON_OF = { planner: "lucide-cpu", worker: "lucide-code-xml", reviewer: "lucide-search-code" } as const;

type Column = { key: string; cell: (r: Record<string, unknown>) => ReactElement };
let Avatar: ComponentType<{ author: string; size?: (typeof SIZES)[number] }>;
let RUN_COLUMNS: Column[];
let authorCell: (r: Record<string, unknown>) => ReactElement;
let LiveActivity: ComponentType<{ q: { data?: Record<string, unknown>[]; error: Error | null } }>;

beforeAll(async () => {
  ({ Avatar } = await import(path.join(WEB, "shared", "Avatar.tsx")));
  ({ RUN_COLUMNS, authorCell } = await import(path.join(WEB, "shared", "columns.tsx")));
  ({ LiveActivity } = await import(path.join(WEB, "views", "overview", "LiveActivity.tsx")));
});

const tile = (author: string, size: (typeof SIZES)[number]) => renderToStaticMarkup(createElement(Avatar, { author, size }));

describe("a built-in role's tile", () => {
  for (const [role, icon] of Object.entries(ICON_OF)) {
    for (const size of SIZES) {
      test(`${role} at ${size} shows Lucide's ${icon.slice(7)} icon and no letters`, () => {
        const html = tile(role, size);
        expect(html).toContain(icon);
        expect(html).toContain("<svg");
        expect(textOf(html).trim()).toBe("");
      });
    }
  }

  test("matches the role without regard to case", () => {
    expect(tile("Worker", "small")).toContain(ICON_OF.worker);
    expect(tile("PLANNER", "medium")).toContain(ICON_OF.planner);
    expect(tile("reViewer", "small")).toContain(ICON_OF.reviewer);
  });

  test("the icon takes the tile's text colour and the tile stays hidden from assistive technology", () => {
    const html = tile("worker", "small");
    expect(html).toMatch(/^<span aria-hidden="true" class="[^"]*\btext-fg\b/);
    expect(html).toContain('stroke="currentColor"');
    expect(html).not.toMatch(/tmb-tone-(run|ok|warn|bad|done)/);
  });

  test("the icon is sized to each tile", () => {
    expect(tile("planner", "small")).toContain('width="12"');
    expect(tile("planner", "medium")).toContain('width="20"');
  });
});

describe("the tiles of tmb and the user", () => {
  test("tmb shows the header's logo mark, one for day and one for night, and no letters", async () => {
    const { AppHeader } = await import(path.join(WEB, "ui", "AppHeader.tsx"));
    const sources = (html: string) => [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
    const header = sources(renderToStaticMarkup(createElement(AppHeader, { home: "#/" })));
    expect(header).toHaveLength(2);
    for (const size of SIZES) {
      const html = tile("tmb", size);
      expect(sources(html)).toEqual(header);
      expect(html).toContain("dark:hidden");
      expect(html).toContain("hidden dark:block");
      expect(textOf(html).trim()).toBe("");
    }
  });

  test("the user shows the user-hexagon in the text colour, sized to the tile, and no letters", () => {
    for (const [size, px] of [["small", 12], ["medium", 20]] as const) {
      const html = tile("human", size);
      expect(html).toContain('d="M12 13a3 3 0 1 0 0 -6a3 3 0 0 0 0 6"');
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain(`width="${px}"`);
      expect(textOf(html).trim()).toBe("");
    }
  });

  test("each keeps its name in words beside the tile", () => {
    for (const [author, name] of [["tmb", "tmb"], ["human", "User"]]) expect(textOf(renderToStaticMarkup(authorCell({ author })))).toBe(name!);
  });
});

describe("every other name", () => {
  for (const [name, letters] of [
    ["swe", "SW"],
    ["Alice", "AL"],
    ["workers", "WO"],
    ["constructor", "CO"],
    ["", "?"],
  ] as const) {
    test(`"${name}" shows "${letters}" and no icon`, () => {
      for (const size of SIZES) {
        const html = tile(name, size);
        expect(textOf(html)).toBe(letters);
        expect(html).not.toContain("<svg");
      }
    });
  }
});

describe("the role's name in words beside its tile", () => {
  test("the Runs & Gates Role column", () => {
    const role = RUN_COLUMNS.find((c) => c.key === "role")!;
    const html = renderToStaticMarkup(role.cell({ role: "reviewer" }));
    expect(html).toContain(ICON_OF.reviewer);
    expect(textOf(html)).toBe("reviewer");
  });

  test("an author cell", () => {
    const html = renderToStaticMarkup(authorCell({ author: "worker" }));
    expect(html).toContain(ICON_OF.worker);
    expect(textOf(html)).toBe("worker");
  });

  test("the Overview's Live Activity row", () => {
    const run = { id: "r", running: false, role: "worker", task_id: "t", task_title: "A task", outcome: "finished", started_at: null, ended_at: null };
    const html = renderToStaticMarkup(createElement(LiveActivity, { q: { data: [run], error: null } }));
    expect(html).toContain(ICON_OF.worker);
    expect(textOf(html, " ")).toMatch(/\bworker\b/);
  });
});

describe("who made a row", () => {
  const agent = (role: string, host = "codex") => ({ kind: "agent", role, host });
  const session: NamedSession = { address: "dash", host: "codex", name: "Dashboard", started_at: "2026-12-20T10:00:00.000Z", told_by: "name" };
  const cell = (row: Record<string, unknown>) => renderToStaticMarkup(authorCell(row));
  const CHIP = /^<span[^>]*><span[^>]*><span role="img" aria-label="Codex" title="Codex" data-app-logo="codex" class="[^"]*size-5/;

  test("a planner is its app's logo on the chip and its session's name, or Planner with no session", () => {
    const named = cell({ author: "planner", created_by: agent("planner"), author_session: session });
    const unnamed = cell({ author: "planner", created_by: agent("planner"), author_session: null });
    for (const html of [named, unnamed]) {
      expect(html).toMatch(CHIP);
      expect(html).not.toContain(ICON_OF.planner);
    }
    expect(textOf(named)).toBe("Dashboard");
    expect(textOf(unnamed)).toBe("Planner");
  });

  test("parentheses follow a session's name only where two read alike", () => {
    expect(textOf(cell({ author: "planner", created_by: agent("planner"), author_session: { ...session, told_by: "address" } }))).toBe("Dashboard (dash)");
  });

  test("a planner whose session's name says its app has a logo that says nothing again", () => {
    const html = cell({ author: "planner", created_by: agent("planner"), author_session: { ...session, name: "Codex 3" } });
    expect(html).toContain('<span aria-hidden="true" data-app-logo="codex"');
    expect(textOf(html)).toBe("Codex 3");
  });

  test("a planner on an app with no logo keeps the planner's icon, named by its app", () => {
    const html = cell({ author: "planner", created_by: agent("planner", "other-app"), author_session: null });
    expect(html).toMatch(/<span role="img" aria-label="([^"]+)" title="\1"[^>]*><span[^>]*><svg[^>]*lucide-cpu/);
    expect(textOf(html)).toBe("Planner");
  });

  test("a subagent keeps its icon or letters on the chip, then its role and its app's bare logo", () => {
    for (const [role, mark] of [["worker", ICON_OF.worker], ["reviewer", ICON_OF.reviewer], ["auditor", ">AU<"]] as const) {
      const html = cell({ author: role, created_by: agent(role), author_session: null });
      expect(html).toContain(mark);
      expect(html).toMatch(new RegExp(`${role} <span role="img" aria-label="Codex" title="Codex" data-app-logo="codex" class="mr-`));
      expect(textOf(html)).not.toContain("Codex");
    }
  });

  test("the user's decision a planner recorded is the user's, and a person on the remote and tmb are as they are named", () => {
    const decided = cell({ author: "human", created_by: agent("planner"), author_session: session });
    expect(textOf(decided)).toBe("User");
    expect(decided).not.toContain("data-app-logo");
    expect(textOf(cell({ author: "octocat", created_by: { kind: "tmb", source: "syncer", remote: "octocat" } }))).toBe("OCoctocat");
    expect(textOf(cell({ author: "tmb", created_by: { kind: "tmb", source: "syncer" } }))).toBe("tmb");
    expect(textOf(cell({ author: null }))).toBe("—");
  });
});
