// An issue's page over a seeded record: the branches linked to it on its remote, and its lock in words.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { IssuePage } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "issues", "IssuePage.tsx"));

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";

let record: TestRecord;
let db: Database;
let queries: RecordQueries;

beforeEach(() => {
  record = openRecord();
  db = new Database(record.path, { readonly: true });
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

function mirrored(fields: Record<string, unknown>): string {
  const { store } = record;
  return store.mirror.createMirrored(SYNCER, "issue", { title: "The goal", body: "", repo_id: store.registerRepo(HUMAN, null), state: "open", remote: REMOTE, remote_id: "I5", remote_url: `https://${REMOTE}/issues/5`, ...fields });
}

function page(id: string): string {
  const detail = { ...queries.issueDetail(id), changed_on_remote: [] };
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(IssuePage, { id, detail })));
}

describe("an issue's linked branches", () => {
  test("are listed by name under Branches", () => {
    const markup = page(mirrored({ linked_branches: JSON.stringify(["feat/one", "fix/two"]) }));
    expect(markup).toContain('aria-label="Branches"');
    for (const name of ["feat/one", "fix/two"]) expect(markup).toContain(`>${name}</span>`);
  });

  test("add nothing when there are none, or none are stored", () => {
    for (const id of [mirrored({ linked_branches: "[]" }), record.store.createIssue(HUMAN, { title: "Local", body: "" })]) expect(page(id)).not.toContain('aria-label="Branches"');
  });
});

describe("a locked issue", () => {
  test("shows a lock icon and the word, with the stored reason", () => {
    const markup = page(mirrored({ locked: 1, lock_reason: "too heated" }));
    expect(markup).toContain("octicon-lock");
    expect(markup).toContain("Locked: too heated<");
  });

  test("shows the word alone when no reason is stored", () => {
    expect(page(mirrored({ locked: 1 }))).toContain("Locked<");
  });

  test("shows no badge when it is not locked, or is local", () => {
    for (const id of [mirrored({ locked: 0 }), record.store.createIssue(HUMAN, { title: "Local", body: "" })]) expect(page(id)).not.toContain("octicon-lock");
  });
});

describe("an issue's sync status", () => {
  const syncSection = (markup: string) => /<section data-sidebar-section="Sync".*?<\/section>/s.exec(markup)?.[0] ?? "";

  test("is Synced, with an icon and the issue's address on the remote, for an issue the record holds an address for", () => {
    const section = syncSection(page(mirrored({})));
    expect(section).toMatch(/<span data-sync-status="synced"[^>]*><svg[^>]*aria-hidden="true"[^>]*class="octicon octicon-sync"[^>]*>.*?<\/svg>Synced<\/span>/s);
    expect(section).toContain(`href="https://${REMOTE}/issues/5"`);
  });

  test("is Local, with an icon and no address, for an issue only the record holds", () => {
    const section = syncSection(page(record.store.createIssue(HUMAN, { title: "Local", body: "" })));
    expect(section).toMatch(/<span data-sync-status="local"[^>]*><svg[^>]*aria-hidden="true"[^>]*class="octicon octicon-device-desktop"[^>]*>.*?<\/svg>Local<\/span>/s);
    expect(section).not.toContain("<a ");
    expect(section).not.toContain("Synced");
  });
});
