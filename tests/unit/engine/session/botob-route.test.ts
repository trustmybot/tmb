import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS } from "../../../../src/engine/index.ts";
import type { Actor, MessageRouteOutcome, Store } from "../../../../src/engine/record/index.ts";
import { type ActAnswer, type BotobServiceProvider, messageActs, takeMessages, type ThreadAnswer } from "../../../../src/engine/session/index.ts";
import { openRecord, withRecordAt, type TestRecord } from "../../../lib/record.ts";
import { connectionsOf } from "./connections-fixtures.ts";

setDefaultTimeout(30_000);

let record: TestRecord;
let sender: string;
let recipient: string;
const actor = (): Actor => ({ kind: "agent", role: "planner", host: "host-a", session: sender });
const signs = { connections: () => connectionsOf(["sender", "recipient"]) };

beforeEach(() => {
  record = openRecord({ botob: { enabled: true, deliver_requests: true } });
  sender = record.store.openSession({ host: "host-a", hostSessionId: "sender", role: "planner" });
  recipient = record.store.openSession({ host: "host-a", hostSessionId: "recipient", role: "planner" });
});

afterEach(() => record.close());

function saveHistoricalRoute(outcome: MessageRouteOutcome): string {
  const { store } = record;
  const { id } = messageActs(store, actor(), signs).request("Run the export tests", recipient);
  store.messageRoutes.add(id, recipient, "botob");
  if (outcome !== "sending") store.messageRoutes.settle(id, outcome);
  return id;
}

test.each<MessageRouteOutcome>(["accepted", "not_sent", "unknown", "sending"])("preserves historical %s without qualifying the alias or replaying its wake", outcome => {
  const id = saveHistoricalRoute(outcome);
  const serviceCalls: string[] = [];
  const provider: BotobServiceProvider = scope => {
    serviceCalls.push(scope);
    return undefined;
  };
  withRecordAt(record.dir, (store: Store) => {
    const wakes: string[] = [];
    const result = OPERATIONS.session_message.run(store, actor(), { action: "list", thread: id }, {
      projectDir: record.dir, ...signs, sessionWakers: () => hostSessionId => void wakes.push(hostSessionId), botobService: provider,
    }) as ThreadAnswer;
    expect(result.messages[0]).toMatchObject({ botob: outcome === "sending" ? "unknown" : outcome });
    expect(result.messages[0]).not.toHaveProperty("botob_delivery");
    expect(store.messageRoutes.get(id)?.outcome).toBe(outcome);
    expect(takeMessages(store, recipient)).toContain("Run the export tests");
    expect(takeMessages(store, recipient)).not.toContain("Run the export tests");
    expect(wakes).toEqual([]);
    expect(serviceCalls).toEqual([]);
  });
});

test("a new request takes the ordinary route even when a historical route exists", () => {
  saveHistoricalRoute("accepted");
  const wakes: string[] = [];
  const newRequest = OPERATIONS.session_message.run(record.store, actor(), { action: "request", to: recipient, text: "Try the new export" }, {
    projectDir: record.dir, ...signs, sessionWakers: () => hostSessionId => void wakes.push(hostSessionId),
  }) as ActAnswer;
  expect(wakes).toEqual(["recipient"]);
  expect(newRequest).not.toHaveProperty("botob");
  expect(newRequest).not.toHaveProperty("botob_delivery");
  expect(record.store.messageRoutes.get(newRequest.id)).toBeNull();
});
