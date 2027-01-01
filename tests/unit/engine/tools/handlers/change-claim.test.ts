// The change_claim tool: each action takes its own fields, only a planner may call it, it acts as the session the call came from, and
// what took its place is named to one that calls session_message.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { defaultPermissions, effectivePermissions } from "../../../../../src/engine/gates/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { routeOutsideChanges } from "../../../../../src/engine/session/index.ts";
import { removedToolRefusal } from "../../../../../src/engine/tools/former-names.ts";
import { OPERATIONS, subagentClaimRefusal, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { context, HUMAN, issueId, PLANNER, refusal, REVIEWER, store, useTaskProject, WORKER } from "../../../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const session = (hostSessionId: string): string => store.openSession({ host: "host-a", hostSessionId, role: "planner" });
const planner = (hostSessionId: string): Actor => ({ ...PLANNER, session: session(hostSessionId) }) as Actor;
const call = (actor: Actor, input: Record<string, unknown>) => OPERATIONS.change_claim.run(store, actor, input, context());

describe("change_claim", () => {
  test("claims, lists, gives up and finishes a change by the id its line gives, in either case", () => {
    const [one, two] = [planner("one"), planner("two")];
    routeOutsideChanges(store, session("one"));
    const change = store.history(store.appendComment(HUMAN, { issueId, kind: "note", body: "Look at this" }))[0]!.id;
    routeOutsideChanges(store, session("one"));
    expect(call(one, { action: "claim", change: change.toLowerCase() })).toMatchObject({ change, held_by: "host-a" });
    expect(call(one, { action: "list" })).toMatchObject({ claims: [{ yours: "holds", change }] });
    expect(refusal(() => call(two, { action: "claim", change })).message).toContain("is claimed by host-a");
    expect(call(one, { action: "give_up", change, why: "No time" })).toEqual({ change, state: "failed" });
    call(two, { action: "claim", change });
    expect(call(two, { action: "done", change })).toEqual({ change, state: "completed" });
  });

  test("a call with a field its action does not take, or without one it needs, is refused and writes nothing", () => {
    const actor = planner("one");
    const change = "01KA0000000000000000000000";
    const before = store.newestEventId();
    for (const [input, why] of [
      [{ action: "claim" }, "claim needs change"],
      [{ action: "done" }, "done needs change"],
      [{ action: "give_up" }, "give_up needs change and why"],
      [{ action: "give_up", change }, "give_up needs why"],
      [{ action: "give_up", change, why: " " }, "why"],
      [{ action: "claim", change, why: "x" }, "claim does not take why"],
      [{ action: "list", change }, "list does not take change"],
      [{ action: "claim", change: "x" }, "change"],
      [{ action: "request", change }, "action"],
      [{ action: "claim", change }, "no session was told of a change"],
    ] as const) {
      expect(refusal(() => call(actor, input)).message).toContain(why);
    }
    expect(store.newestEventId()).toBe(before);
  });

  test("the planner alone holds it", () => {
    for (const actor of [HUMAN, WORKER, REVIEWER]) expect(refusal(() => call(actor, { action: "list" })).message).toContain("change.claim");
    for (const role of ["worker", "reviewer"]) expect(toolsOutOfReach(new Set(defaultPermissions(role)))).toContain("change_claim");
    expect(toolsOutOfReach(new Set(defaultPermissions("planner")))).not.toContain("change_claim");
  });
});

test("a stored grant or removal of session.message changes no role's permissions", () => {
  for (const change of ["grant", "revoke"] as const) {
    for (const role of ["planner", "worker"]) expect(effectivePermissions(role, [{ role, permission: "session.message", change }])).toEqual(defaultPermissions(role));
  }
});

describe("the refusal of a subagent's call", () => {
  test.each([undefined, "planner"])("with the role %p, a subagent's is refused and the main session's goes on", (role) => {
    expect(subagentClaimRefusal({ isFromSubagent: true, role })).toMatch(/planner's own session.*reports to the agent that started it/);
    expect(subagentClaimRefusal({ isFromSubagent: false, role })).toBeNull();
  });

  test.each(["worker", "reviewer", "designer"])("one that names the role %s goes on to the permission check, whoever made it", (role) => {
    for (const isFromSubagent of [true, false]) expect(subagentClaimRefusal({ isFromSubagent, role })).toBeNull();
  });
});

test("a call of session_message is refused with the tools that took its place", () => {
  expect(removedToolRefusal("session_message")).toBe("session_message is gone: claim an outside change with change_claim, and write to another planner session with BoToB (~/.local/bin/btb send)");
  expect(removedToolRefusal("change_claim")).toBeNull();
});
