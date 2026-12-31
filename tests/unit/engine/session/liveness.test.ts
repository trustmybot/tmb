// A run started under an earlier session of a conversation is activity of the conversation's current session.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor } from "../../../../src/engine/record/index.ts";
import { openRuns, sessionLiveness } from "../../../../src/engine/session/index.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "host-a";
const LONG_AGO = "2026-01-01T00:00:00.000Z";

let record: TestRecord;

beforeEach(() => {
  record = openRecord();
});

afterEach(() => {
  record.close();
});

const openSession = (hostSessionId: string) => record.store.openSession({ host: HOST, hostSessionId, role: "planner" });

/** What makes a session live when its own last event is long past. */
function liveBy(id: string) {
  const { store } = record;
  const now = new Date();
  return sessionLiveness(store, openRuns(store, now), now)({ id, host: HOST, last_event_at: LONG_AGO });
}

test("a run started under an earlier session counts for the conversation's current one, and for no other conversation's", () => {
  const { store } = record;
  const earlier = openSession("s-1");
  const planner: Actor = { kind: "agent", role: "planner", host: HOST, session: earlier };
  store.appendRun(planner, { role: "worker" });
  const other = openSession("s-other");
  const later = openSession("s-2");
  expect(liveBy(earlier)).toBe("recent_event");
  expect(liveBy(later)).toBeNull();

  store.conversations.join(planner, later, store.getSession(earlier)!.conversationId!);

  expect(liveBy(later)).toBe("recent_event");
  expect(liveBy(earlier)).toBeNull();
  expect(liveBy(other)).toBeNull();
});
