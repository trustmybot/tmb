// A run started under an earlier session of a conversation is activity of the conversation's current session, and a session
// another project's tool server names is not live by its host's activity.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor } from "../../../../src/engine/record/index.ts";
import { type ActivitySource, type Connections, openRuns, sessionLiveness } from "../../../../src/engine/session/index.ts";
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
function liveBy(id: string, { lastEventAt = LONG_AGO, source, connections }: { lastEventAt?: string; source?: ActivitySource; connections?: Connections } = {}) {
  const { store } = record;
  const now = new Date();
  return sessionLiveness(store, openRuns(store, now, source), now, source, connections)({ id, host: HOST, last_event_at: lastEventAt })?.by ?? null;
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

describe("a session another project's tool server names, beside a tool server here that names none", () => {
  const source: ActivitySource = { projectDir: "/shop", probe: () => new Date() };
  const named = (...ids: string[]) => ids.map((hostSessionId) => ({ host: HOST, hostSessionId }));
  const connections = (here: string[], elsewhere?: string[]): Connections => ({ sessions: named(...here), unnamed: true, namingHosts: [HOST], ...(elsewhere && { elsewhere: named(...elsewhere) }) });

  test("is not live by its host's activity, and one that no other project names is", () => {
    const id = openSession("s-1");
    expect(liveBy(id, { source, connections: connections([], ["s-1"]) })).toBeNull();
    expect(liveBy(id, { source, connections: connections([], ["s-other"]) })).toBe("recent_event");
    expect(liveBy(id, { source, connections: connections([]) })).toBe("recent_event");
  });

  test("is the named one alone, current or not, and the one that carries it on is live by its own host's activity", () => {
    const earlier = openSession("s-1");
    const later = openSession("s-2");
    record.store.conversations.join({ kind: "agent", role: "planner", host: HOST, session: earlier }, later, record.store.getSession(earlier)!.conversationId!);
    const judged = (id: string) => liveBy(id, { source, connections: connections([], ["s-1"]) });
    expect({ earlier: judged(earlier), later: judged(later) }).toEqual({ earlier: null, later: "recent_event" });
  });

  test("is live by a recent event in this record", () => {
    const id = openSession("s-1");
    expect(liveBy(id, { lastEventAt: new Date().toISOString(), source, connections: connections([], ["s-1"]) })).toBe("recent_event");
  });

  test("is live by a run still running under it", () => {
    const id = openSession("s-1");
    record.store.appendRun({ kind: "agent", role: "planner", host: HOST, session: id }, { role: "worker" });
    expect(liveBy(id, { source, connections: connections([], ["s-1"]) })).toBe("recent_event");
  });

  test("is live by its connection when a tool server here names it too", () => {
    const id = openSession("s-1");
    expect(liveBy(id, { source, connections: connections(["s-1"], ["s-1"]) })).toBe("connection");
  });
});
