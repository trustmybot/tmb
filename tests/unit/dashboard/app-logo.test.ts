// The logo of the app a session runs in, and a session's words beside it or alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { NamedSession } from "../../../src/dashboard/record/index.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const SHARED = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "index.ts");
type LogoProps = { host: string | null; size?: "text" | "small" | "medium"; isNamedBeside?: boolean; billedAs?: NamedSession["billed_as"] };
const { AppLogo, SessionName, sessionText } = (await import(SHARED)) as {
  AppLogo: ComponentType<LogoProps>;
  SessionName: ComponentType<{ session: NamedSession }>;
  sessionText: (session: NamedSession) => string;
};

const APPS = [["claude-code", "Claude Code", "0 0 24 24"], ["codex", "Codex", "0 0 24 24"], ["antigravity", "Antigravity", "0 0 113 113"]] as const;
const logo = (props: LogoProps) => renderToStaticMarkup(createElement(AppLogo, props));

describe("an app's logo", () => {
  for (const [host, name, viewBox] of APPS) {
    test(`of ${host} says ${name} to a screen reader and on hover, and is drawn in the text colour at every size`, () => {
      for (const size of ["text", "small", "medium"] as const) {
        const html = logo({ host, size });
        expect(html).toStartWith(`<span role="img" aria-label="${name}" title="${name}"`);
        expect(html).toContain(`viewBox="${viewBox}"`);
        expect([...html.matchAll(/(?:fill|stroke|color)="([^"]*)"/g)].map(([, colour]) => colour)).toEqual(["currentColor"]);
        expect(textOf(html)).toBe("");
      }
    });
  }

  test("is as large as the text when bare, and as an icon on the chip", () => {
    expect((["text", "small", "medium"] as const).map((size) => /<svg[^>]* width="([^"]*)"/.exec(logo({ host: "codex", size }))![1])).toEqual(["1em", "12", "20"]);
  });

  test("is hidden from a screen reader when the words beside it name the app", () => {
    const html = logo({ host: "codex", isNamedBeside: true });
    expect(html).toStartWith('<span aria-hidden="true"');
    expect(html).not.toMatch(/title=|aria-label=/);
  });

  test("on the chip of a session billed by the API has a dashed border and always says so, and a bare one has no mark", () => {
    for (const isNamedBeside of [false, true]) {
      const html = logo({ host: "codex", size: "medium", isNamedBeside, billedAs: "api" });
      expect(html).toStartWith('<span role="img" aria-label="Codex, billed by the API" title="Codex, billed by the API"');
      expect(html).toContain("data-api-border");
    }
    expect(logo({ host: "codex", size: "medium" })).not.toContain("data-api-border");
    expect(logo({ host: "codex", billedAs: "api" })).toBe(logo({ host: "codex" }));
  });

  test("on the chip of a session on a local model has the small computer on a solid border and always says so, and a bare one has no mark", () => {
    for (const [size, width] of [["small", 13], ["medium", 20]] as const) {
      for (const isNamedBeside of [false, true]) {
        const html = logo({ host: "codex", size, isNamedBeside, billedAs: "local" });
        expect(html).toStartWith('<span role="img" aria-label="Codex, local model" title="Codex, local model"');
        expect(html).toMatch(new RegExp(`<svg data-local-mark="" viewBox="[^"]+" width="${width}"`));
        expect(html).not.toMatch(/data-api-border|border-transparent/);
      }
    }
    expect(logo({ host: "codex", billedAs: "local" })).toBe(logo({ host: "codex" }));
  });

  test("on the chip of a subscription, or of a billing not recorded, has no mark and no words for it", () => {
    for (const billedAs of ["subscription", "not_recorded"] as const) expect(logo({ host: "codex", size: "small", billedAs })).toBe(logo({ host: "codex", size: "small" }));
  });

  test("the API's dashes are even, sized to the chip, with one centred on the middle of each side", () => {
    for (const [size, side, radius, stroke, dashes] of [["small", 20, 7, 1.25, 12], ["medium", 40, 11, 1.5, 16]] as const) {
      const html = logo({ host: "codex", size, billedAs: "api" });
      const [, dash, gap] = /stroke-dasharray="([\d.]+) ([\d.]+)"/.exec(html)!.map(Number);
      const offset = Number(/stroke-dashoffset="([-\d.]+)"/.exec(html)![1]);
      expect([dash, dash! + gap!]).toEqual([0.42, 1]);
      for (const attribute of [`width="${side - stroke}"`, `rx="${radius - stroke / 2}"`, `pathLength="${dashes}"`, `stroke-width="${stroke}"`, 'stroke-linecap="round"']) expect(html).toContain(attribute);
      const straight = side - 2 * radius;
      const middleOfTop = (dashes * straight) / 2 / (4 * straight + 2 * Math.PI * (radius - stroke / 2));
      expect(middleOfTop + offset).toBeCloseTo(0.42 / 2, 2);
      expect(dashes % 4).toBe(0);
    }
  });

  test("gives way to the app's name in words for a host with none", () => {
    for (const size of ["text", "small", "medium"] as const) expect(logo({ host: "host-quiet", size })).toBe("<span>Host Quiet</span>");
    expect(logo({ host: "constructor" })).toBe("<span>Constructor</span>");
    expect(logo({ host: null })).toBe("<span>Host not recorded</span>");
    expect(logo({ host: "host-quiet", isNamedBeside: true })).toBe("");
  });
});

describe("a session", () => {
  const session = (extra: Partial<NamedSession> = {}): NamedSession => ({ host: "codex", address: null, name: null, started_at: "2025-12-20T10:00:00.000Z", told_by: "name", billed_as: "subscription", api: null, ...extra });
  const inLine = (extra?: Partial<NamedSession>) => textOf(renderToStaticMarkup(createElement(SessionName, { session: session(extra) })));
  const both = (extra?: Partial<NamedSession>) => [inLine(extra), sessionText(session(extra))];
  const started = (words: string) => expect(words).toMatch(/^[^(]+ \(started .*2025.*:00.*\)$/);

  test("alone of its name is its name, else its address in words, else its app", () => {
    expect(both({ name: "Fix login", address: "fix-login" })).toEqual(["Fix login", "Fix login"]);
    expect(both({ address: "code-graph" })).toEqual(["Code Graph", "Code Graph"]);
    expect(both()).toEqual(["Codex", "Codex"]);
  });

  test("of one name on two apps has its app in parentheses only where there is no logo", () => {
    expect(both({ name: "Fix login", told_by: "app" })).toEqual(["Fix login", "Fix login (Codex)"]);
    expect(both({ name: "Codex 3", told_by: "app" })).toEqual(["Codex 3", "Codex 3"]);
  });

  test("of one name on one app has its address in parentheses, else when it started", () => {
    expect(both({ name: "TMB", address: "tmb-3", told_by: "address" })).toEqual(["TMB (tmb-3)", "TMB (tmb-3)"]);
    expect(both({ name: "TMB", address: "tmb-3", told_by: "app_and_address" })).toEqual(["TMB (tmb-3)", "TMB (Codex, tmb-3)"]);
    for (const words of [...both({ name: "Fix login", told_by: "address" }), ...both({ told_by: "address" })]) started(words);
  });

  test("on a host with no logo has the host's name before its own, said once", () => {
    expect(inLine({ host: "host-quiet", name: "Schema" })).toBe("Host Quiet · Schema");
    expect(inLine({ host: "host-quiet" })).toBe("Host Quiet");
  });
});
