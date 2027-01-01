// The logo of the app a session runs in, and a session's words beside it or alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";
import type { NamedSession } from "../../../src/dashboard/answers/index.ts";
import { NamedSessions } from "../../../src/dashboard/record/named-sessions.ts";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const SHARED = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "index.ts");
type LogoProps = { host: string | null; size?: "text" | "small" | "medium"; isNamedBeside?: boolean; billedAs?: NamedSession["billed_as"] };
const { AppLogo, SessionName, sessionText, sessionWords } = (await import(SHARED)) as {
  AppLogo: ComponentType<LogoProps>;
  SessionName: ComponentType<{ session: NamedSession }>;
  sessionText: (session: NamedSession) => string;
  sessionWords: (session: NamedSession) => string;
};

const APPS = [["claude-code", "Claude Code", "0 0 24 24"], ["codex", "Codex", "0 0 24 24"], ["antigravity", "Antigravity", "0 0 113 113"]] as const;
const logo = (props: LogoProps) => renderToStaticMarkup(createElement(AppLogo, props));
const chipClasses = (html: string) => /class="([^"]*)"/.exec(html)![1]!.split(/\s+/).filter(Boolean).sort();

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

  for (const [billedAs, words, mark, otherMark, shape, outline] of [
    ["api", "billed by the API", "data-api-mark", "data-local-mark", "cloud", "M4.5 10.5h6.2a2.4 2.4 0 0 0 .3-4.78A3.6 3.6 0 0 0 4.2 5.2A2.7 2.7 0 0 0 4.5 10.5z"],
    ["local", "local model", "data-local-mark", "data-api-mark", "small computer", "M4 3h7v5H4z"],
  ] as const) {
    test(`on the chip of a session marked “${words}” has the ${shape} on a solid border and always says so, and a bare one has no mark`, () => {
      for (const [size, width, position] of [["small", 13, "-right-1.5 -bottom-1"], ["medium", 20, "-right-1.5 -bottom-1.5"]] as const) {
        const unmarked = chipClasses(logo({ host: "codex", size }));
        for (const isNamedBeside of [false, true]) {
          const html = logo({ host: "codex", size, isNamedBeside, billedAs });
          expect(html).toStartWith(`<span role="img" aria-label="Codex, ${words}" title="Codex, ${words}"`);
          expect(html).toMatch(new RegExp(`<svg ${mark}="" viewBox="0 0 15 13" width="${width}"[^>]* class="[^"]* ${RegExp.escape(position)}"`));
          for (const fill of ["var(--tmb-popover)", "none"]) expect(html).toContain(`<path d="${outline}" fill="${fill}"`);
          expect(html).not.toContain(otherMark);
          expect(chipClasses(html)).toEqual([...unmarked, "relative"].sort());
        }
      }
      expect(logo({ host: "codex", billedAs })).toBe(logo({ host: "codex" }));
    });
  }

  test("on the chip of a subscription, or of a billing not recorded, has no mark and no words for it", () => {
    for (const billedAs of ["subscription", "not_recorded"] as const) expect(logo({ host: "codex", size: "small", billedAs })).toBe(logo({ host: "codex", size: "small" }));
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
    for (const name of ["Codex", "Codex 3"]) expect(both({ name, told_by: "app" })).toEqual([name, name]);
  });

  test("of one name on one app has its address in parentheses, else when it started", () => {
    expect(both({ name: "TMB", address: "tmb-3", told_by: "address" })).toEqual(["TMB (tmb-3)", "TMB (tmb-3)"]);
    expect(both({ name: "TMB", address: "tmb-3", told_by: "app_and_address" })).toEqual(["TMB (tmb-3)", "TMB (Codex, tmb-3)"]);
    for (const words of [...both({ name: "Fix login", told_by: "address" }), ...both({ told_by: "address" })]) started(words);
  });

  for (const name of ["dashboard", "Dashboard", "DASHBOARD"]) {
    test(`that ended shows its address beside an open one also named ${name}, which shows its name alone`, () => {
      const record = openRecord();
      try {
        const [ended, open] = ["dashboard", "dashboard-2"].map((address) => {
          const id = record.store.openSession({ host: "codex", hostSessionId: address, role: "planner" });
          record.store.sessions.setHostName({ kind: "human" }, id, name);
          record.store.sessions.setName({ kind: "human" }, id, address, "tmb");
          return id;
        }) as [string, string];
        record.store.endSession("codex", "dashboard");
        const names = new NamedSessions(record.store, {});
        for (const words of [sessionWords, sessionText]) expect([ended, open].map((id) => words(names.now(id)))).toEqual([`${name} (dashboard)`, name]);
      } finally {
        record.close();
      }
    });
  }

  test("that shares its name is told by its app, and by its address too where the apps are the same", () => {
    const record = openRecord();
    try {
      const open = (host: string, address: string) => {
        const id = record.store.openSession({ host, hostSessionId: address, role: "planner" });
        record.store.sessions.setHostName({ kind: "human" }, id, "Dashboard");
        record.store.sessions.setName({ kind: "human" }, id, address, "tmb");
        return id;
      };
      const toldBy = (ids: readonly string[]) => ids.map((id) => new NamedSessions(record.store, {}).now(id).told_by);
      const one = open("claude-code", "dashboard");
      expect(toldBy([one])).toEqual(["name"]);
      const two = open("codex", "dashboard-2");
      expect(toldBy([one, two])).toEqual(["app", "app"]);
      const three = open("codex", "dashboard-3");
      expect(toldBy([one, two, three])).toEqual(["app", "app_and_address", "app_and_address"]);
    } finally {
      record.close();
    }
  });

  test.each(["You", "you", "YOU", " Y o u ", "Y\u00F3u", "You!", "Y\u200Bou", "You\u3164", "\uFF39\uFF4F\uFF55", "\u0423\u043E\u0075", "\u03A5\u03BF\u03C5", "\u04AEOU"])("whose name reads as the user's word is marked as a bro's: %j", (name) => {
    expect([sessionWords, sessionText].map((words) => words(session({ name })))).toEqual([`bro “${name}”`, `bro “${name}”`]);
  });

  test.each(["Youth", "Your Planner", "Yo", "Bayou", "\u042E\u043B\u0438\u044F"])("whose name only looks close to the user's word keeps it: %j", (name) => {
    expect(sessionWords(session({ name }))).toBe(name);
  });

  test("on a host with no logo has the host's name before its own, said once", () => {
    expect(inLine({ host: "host-quiet", name: "Schema" })).toBe("Host Quiet · Schema");
    expect(inLine({ host: "host-quiet" })).toBe("Host Quiet");
  });
});
