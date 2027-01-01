// Every call the gate answered in a test, in order, with what it was asked and answered. As a gate decision the record holds only a
// refusal, a call allowed without judging it, or an allow that turned down the claim of a start line; of every kind of allowed call it keeps
// the newest outside the log, without a reason.
import { afterEach, beforeEach, spyOn } from "bun:test";
import type { Actor, GateAnswer } from "../../src/engine/record/index.ts";
import { Store } from "../../src/engine/record/store.ts";

export type GateCall = { event: string; decision: GateAnswer; reason: string; sessionId: string | null; runId: string | null; createdBy: Actor };

/** Keeps the calls of the gate in each test of the calling file, made in this process; returns their reader. */
export function useGateCalls(): () => GateCall[] {
  let calls: GateCall[] = [];
  let spy: { mockRestore(): void };
  beforeEach(() => {
    calls = [];
    const answer = Store.prototype.answerGateDecision;
    spy = spyOn(Store.prototype, "answerGateDecision").mockImplementation(function (this: Store, ...given) {
      const [actor, id, decision, reason, runId = null, event] = given;
      const asked = this["log"].db.query("SELECT event, session_id AS sessionId FROM pending_gate_calls WHERE id = ?").get(id) as Pick<GateCall, "event" | "sessionId"> | null;
      answer.apply(this, given);
      calls.push({ event: event ?? asked!.event, decision, reason, sessionId: asked!.sessionId, runId, createdBy: actor });
    });
  });
  afterEach(() => spy.mockRestore());
  return () => calls;
}
