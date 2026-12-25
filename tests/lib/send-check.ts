import type { RemoteIssueEdit, RemoteIssueTarget, SendCheck } from "../../src/engine/index.ts";

/** What a stand-in writer asks right before its write, as the real one does: that these fields of the edit may be sent over what the record holds. */
export function sendCheck(target: RemoteIssueTarget, edit: RemoteIssueEdit): SendCheck {
  const named = Object.entries(edit).flatMap(([field, value]) => (value === undefined ? [] : [field === "status" ? "state" : field]));
  const sending = [...new Set(named)] as SendCheck["sending"][number][];
  return { remote: target.remote, differing: sending.map((field) => ({ field, over: "base" })), sending };
}
