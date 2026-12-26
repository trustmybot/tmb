// The session_message tool (trustmybot/tmb#1146): each action takes its own fields, only a planner may call it, and it acts as the
// session the call came from.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, type SessionMessageResult, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { defaultPermissions } from "../../../../../src/engine/gates/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { context, HUMAN, PLANNER, REVIEWER, refusal, store, useTaskProject, WORKER } from "./tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const planner = (hostSessionId: string): Actor => ({ ...PLANNER, session: store.openSession({ host: "host-a", hostSessionId, role: "planner" }) }) as Actor;
const call = (actor: Actor, input: Record<string, unknown>, extra = {}) => OPERATIONS.session_message.run(store, actor, input, { ...context(), ...extra }) as SessionMessageResult;

describe("session_message", () => {
  test("a request about an issue goes to the session its host's name names, and is claimed and answered through the tool", () => {
    const [from, to] = [planner("one"), planner("two")];
    const issue = store.createIssue(HUMAN, { title: "Export", labels: [] });
    const sessionNames = (host: string) => new Map(host === "host-a" ? [["two", "Billing work"]] : []);
    const sent = call(from, { action: "request", text: "Run the tests", to: "Billing work", issue_id: issue }, { sessionNames }) as { id: string };
    expect(sent).toMatchObject({ from: "host-a", to: "billing-work", issue_id: issue, state: "submitted" });
    expect(call(to, { action: "claim", message: sent.id })).toMatchObject({ held_by: "billing-work" });
    call(to, { action: "answer", message: sent.id, text: "Green" });
    expect(call(from, { action: "list", thread: sent.id })).toMatchObject({ messages: [{ state: "completed" }, { kind: "answer", text: "Green" }] });
  });

  test("a call with a field its action does not take, or without one it needs, is refused and writes nothing", () => {
    const actor = planner("one");
    const before = store.newestEventId();
    for (const [input, why] of [
      [{ action: "notice", text: "x", to: "two" }, "does not take to"],
      [{ action: "answer", text: "x" }, "needs message"],
      [{ action: "claim" }, "needs message, a request's id, or change"],
      [{ action: "claim", message: "01KA0000000000000000000000", change: "01KA0000000000000000000000" }, "not both"],
      [{ action: "request", text: "x", issue_id: "01KA0000000000000000000000" }, "no issue"],
      [{ action: "claim", message: "01KA0000000000000000000000" }, "no message"],
    ] as const) {
      expect(refusal(() => call(actor, input)).message).toContain(why);
    }
    expect(store.newestEventId()).toBe(before);
  });

  test("the planner alone holds it", () => {
    for (const actor of [HUMAN, WORKER, REVIEWER]) expect(refusal(() => call(actor, { action: "list" })).message).toContain("session.message");
    for (const role of ["worker", "reviewer"]) expect(toolsOutOfReach(new Set(defaultPermissions(role)))).toContain("session_message");
    expect(toolsOutOfReach(new Set(defaultPermissions("planner")))).not.toContain("session_message");
  });
});
