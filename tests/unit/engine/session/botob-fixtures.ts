// A stand-in enrollment for the tests of wakes through BoToB: no test runs btb.
import { expect } from "bun:test";
import type { Store } from "../../../../src/engine/record/index.ts";

export const nameOf = (hostSessionId: string): string => "bound-" + hostSessionId;
export const refOf = (hostSessionId: string): string => "reference-" + hostSessionId;

/** Stores a verified binding of the session, as its enrollment does. */
export function bindSession(store: Store, sessionId: string, hostSessionId: string, scope: string, overrides: { name?: string; bindingRef?: string; scope?: string; verifiedAt?: string } = {}): void {
  expect(store.botobDelivery.saveBinding({
    sessionId, hostSessionId, name: nameOf(hostSessionId), bindingRef: refOf(hostSessionId), scope,
    verifiedAt: "2026-12-30T10:00:00.000Z", ...overrides,
  })).toBe(true);
}
