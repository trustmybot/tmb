// The mark of whoever acted: tmb's logo mark, the user's user-hexagon, a planner's app or its own icon, the logo of a
// subagent's model's maker, every other name's two letters; and the name in words wherever a mark is shown.
import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModelVendor } from "../../../src/engine/record/model-names.ts";
import { textOf } from "./html-text.ts";
import type { NamedSession } from "../../../src/dashboard/answers/index.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SIZES = ["small", "medium"] as const;
const PLANNER_ICON = "lucide-cpu";

type Column = { key: string; cell: (r: Record<string, unknown>) => ReactElement };
let Avatar: ComponentType<{ author: string; size?: (typeof SIZES)[number] }>;
let RUN_COLUMNS: Column[];
let setUserName: (name: string | null) => void;
let roleMark: (role: string) => ReactElement | null;
let authorCell: (r: Record<string, unknown>) => ReactElement;

beforeAll(async () => {
  ({ Avatar } = await import(path.join(WEB, "shared", "Avatar.tsx")));
  ({ RUN_COLUMNS, authorCell } = await import(path.join(WEB, "shared", "columns.tsx")));
  ({ setUserName } = await import(path.join(WEB, "shared", "index.ts")));
  ({ roleMark } = await import(path.join(WEB, "views", "runs", "filterMarks.tsx")));
});
afterEach(() => setUserName(null));

/** Every vendor in the engine's table of model names: the type check fails when the table gains or loses one. */
const VENDORS: Record<ModelVendor, true> = {
  Anthropic: true, OpenAI: true, Google: true, Alibaba: true, DeepSeek: true, Meta: true, "Z.ai": true, "Moonshot AI": true, "Mistral AI": true, MiniMax: true,
  NVIDIA: true, Xiaomi: true, Microsoft: true, IBM: true, xAI: true, Cohere: true, Ai2: true, Tencent: true, StepFun: true, ByteDance: true,
};

const tile = (author: string, size: (typeof SIZES)[number]) => renderToStaticMarkup(createElement(Avatar, { author, size }));

describe("the planner's tile", () => {
  test("shows Lucide's cpu icon in the text colour, sized to the tile, with no letters, hidden from assistive technology", () => {
    for (const [size, px] of [["small", 12], ["medium", 20]] as const) {
      const html = tile("PLANNER", size);
      expect(html).toContain(PLANNER_ICON);
      expect(html).toMatch(/^<span aria-hidden="true" class="[^"]*\btext-fg\b/);
      expect(html).toContain('stroke="currentColor"');
      expect(html).toContain(`width="${px}"`);
      expect(textOf(html).trim()).toBe("");
    }
  });
});

describe("the tiles of tmb and the user", () => {
  test("tmb shows the logo's blades alone, one image for day and one for night, sized to the tile, and no letters", () => {
    const drawing = (file: string) => readFileSync(file, "utf8");
    const paths = (svg: string) => svg.match(/<path [^>]+>/g);
    for (const [size, px] of [["small", 12], ["medium", 20]] as const) {
      const html = tile("tmb", size);
      const images = html.match(/<img [^>]+>/g)!;
      expect(images).toHaveLength(2);
      for (const [image, theme, shown] of [[images[0]!, "light", "dark:hidden"], [images[1]!, "dark", "hidden dark:block"]] as const) {
        expect(image).toContain(`width="${px}" height="${px}"`);
        expect(image).toContain(shown);
        const blades = drawing(/src="([^"]+)"/.exec(image)![1]!);
        expect(paths(blades)).toHaveLength(6);
        expect(paths(blades)).toEqual(paths(drawing(path.join(WEB, "assets", `trustmybot-mark-${theme}.svg`))));
        expect(blades).not.toContain("<rect");
      }
      expect(html).not.toContain("size-full");
      expect(textOf(html).trim()).toBe("");
    }
  });

  test("with a name in git the user is that name and its first two letters, with no icon, on a row and in the Role filter", () => {
    setUserName("Zed Shaw");
    for (const size of SIZES) {
      expect(textOf(tile("human", size))).toBe("ZE");
      expect(tile("human", size)).not.toContain("<svg");
    }
    expect(renderToStaticMarkup(roleMark("human")!)).toBe(tile("human", "small"));
    expect(textOf(renderToStaticMarkup(authorCell({ author: "human" })))).toBe("ZEZed Shaw");
    expect(textOf(renderToStaticMarkup(authorCell({ author: "octocat" })))).toBe("OCoctocat");
  });

  test("a user named as a role or as tmb is still by their letters", () => {
    for (const [name, letters] of [["tmb", "TM"], ["planner", "PL"]] as const) {
      setUserName(name);
      expect(textOf(tile("human", "small"))).toBe(letters);
      expect(tile("human", "small")).not.toMatch(/<svg|<img/);
    }
  });

  test("with no name in git the user shows the user-hexagon in the text colour, sized to the tile, and no letters", () => {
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
    ["worker", "WO"],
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

describe("a subagent's chip", () => {
  const byRole = (run: Record<string, unknown>) => renderToStaticMarkup(RUN_COLUMNS.find((c) => c.key === "role")!.cell(run));
  const LOGO = (name: string) => `<span role="img" aria-label="${name}" title="${name}"`;

  test("is its model's maker's logo, in the text colour, for every role, which stands in words", () => {
    for (const role of ["worker", "reviewer", "auditor"]) {
      for (const [maker, path] of [["Anthropic", "M4.709 15.955"], ["OpenAI", "M9.205 8.658"], ["Google", "M11.04 19.32"]] as const) {
        const html = byRole({ role, host: "codex", maker, api: null });
        expect(html).toContain(LOGO(maker));
        expect(html).toContain(path);
        expect(html).toContain('fill="currentColor"');
        expect(html).not.toMatch(/data-app-logo|data-api-mark/);
        expect(textOf(html)).toBe(role);
      }
    }
  });

  test("is a logo in the text colour, each maker's own, for every vendor in the table of model names", () => {
    const vendors = Object.keys(VENDORS);
    const paths = vendors.map((maker) => {
      const html = byRole({ role: "worker", maker, api: null });
      expect(html).toContain(LOGO(maker));
      expect(html).toContain('fill="currentColor"');
      expect(html).not.toContain("octicon-question");
      return / d="([^"]+)"/.exec(html)![1];
    });
    expect(new Set(paths).size).toBe(vendors.length);
  });

  test("is a named question mark for a maker with no logo here and for a model not recorded", () => {
    for (const [maker, name] of [["unknown", "Logo not available"], ["constructor", "Logo not available"], [null, "Model not recorded"]] as const) {
      const html = byRole({ role: "worker", maker, api: null });
      expect(html).toContain(LOGO(name));
      expect(html).toContain("octicon-question");
      expect(textOf(html)).toBe("worker");
    }
  });

  test("has the cloud on a solid border and says so when the API billed the run, a question mark's too", () => {
    for (const [maker, name] of [["Anthropic", "Anthropic"], [null, "Model not recorded"]] as const) {
      const html = byRole({ role: "worker", maker, billed_as: "api", api: "OpenRouter API" });
      expect(html).toContain(LOGO(`${name}, billed by the API`));
      expect(html).toContain("data-api-mark");
      expect(html).not.toContain("border-transparent");
      expect(textOf(html)).toBe("worker");
    }
  });
});

describe("a subagent's chip on a local model", () => {
  test("keeps its logo or question mark on a solid border, with the small computer, and says so", () => {
    for (const [maker, name] of [["OpenAI", "OpenAI"], ["unknown", "Logo not available"]] as const) {
      const html = renderToStaticMarkup(RUN_COLUMNS.find((c) => c.key === "role")!.cell({ role: "worker", maker, billed_as: "local", api: null }));
      expect(html).toContain(`<span role="img" aria-label="${name}, local model" title="${name}, local model"`);
      expect(html).toContain("data-local-mark");
      expect(html).not.toMatch(/data-api-mark|border-transparent/);
      expect(textOf(html)).toBe("worker");
    }
  });
});

describe("who made a row", () => {
  const agent = (role: string, host = "codex") => ({ kind: "agent", role, host });
  const session: NamedSession = { address: "dash", host: "codex", name: "Dashboard", started_at: "2026-12-20T10:00:00.000Z", told_by: "name", billed_as: "subscription", api: null };
  const cell = (row: Record<string, unknown>) => renderToStaticMarkup(authorCell(row));
  const CHIP = /^<span[^>]*><span[^>]*><span role="img" aria-label="Codex" title="Codex" data-app-logo="codex" class="[^"]*size-5/;

  test("a planner is its app's logo on the chip and its session's name, or Planner with no session", () => {
    const named = cell({ author: "planner", created_by: agent("planner"), author_session: session });
    const unnamed = cell({ author: "planner", created_by: agent("planner"), author_session: null });
    for (const html of [named, unnamed]) {
      expect(html).toMatch(CHIP);
      expect(html).not.toContain(PLANNER_ICON);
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
    expect(html).toMatch(/<span role="img" aria-label="([^"]+)" title="\1"[^>]*><svg[^>]*lucide-cpu/);
    expect(textOf(html)).toBe("Planner");
  });

  test("a planner's chip is marked when its session is billed by the API, on an app with no logo too", () => {
    for (const host of ["codex", "other-app"]) {
      const html = cell({ author: "planner", created_by: agent("planner", host), author_session: { ...session, host, billed_as: "api", api: "API" } });
      expect(html).toMatch(/aria-label="[^"]+, billed by the API"/);
      expect(html).toContain("data-api-mark");
    }
  });

  test("a subagent's entry is by what its own run ran on, and a question mark when none is tied to it", () => {
    const by = (author_ran_on: unknown) => cell({ author: "worker", created_by: agent("worker"), author_session: null, author_ran_on });
    expect(by({ maker: "OpenAI", api: null })).toContain('aria-label="OpenAI"');
    for (const none of [null, undefined, { maker: null, api: null }]) expect(by(none)).toContain('aria-label="Model not recorded"');
    expect(textOf(by(null))).toBe("worker");
    expect(by(null)).not.toContain("data-app-logo");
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
