// The answer of a shared program that took the place of tmb's hook: a private file of one attempt, which the program writes as its
// standard output and a process of tmb's own reads afterwards, so none of it reaches the chat.
import { closeSync, lstatSync, openSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { openProjectStore } from "../../engine/index.ts";
import { enrollmentResultsDirectory, isBotobEnrollmentNonce, isBotobEnrollmentSession, readPrivateResult, removeFile } from "./botob-enrollment-helper.ts";
import { eligibleSession } from "./botob-lifecycle.ts";

type DirectHost = Pick<HostAdapter, "id"> & { botobEnrollment: NonNullable<HostAdapter["botobEnrollment"]> };
type Bound = { state: "bound"; name: string; bindingRef: string; verifiedAt: string };
type Found = { state: "waiting" | "refused" } | Bound;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export class EnrollmentAnswer {
  readonly file: string;

  constructor(managedDir: string, readonly host: DirectHost, readonly hostSessionId: string, nonce: string) {
    if (!isBotobEnrollmentSession(hostSessionId) || !isBotobEnrollmentNonce(nonce)) throw new Error("Invalid BoToB enrollment attempt");
    this.file = path.join(enrollmentResultsDirectory(managedDir), `${host.id}-${hostSessionId}-${nonce}.json`);
  }

  exists(): boolean {
    return lstatSync(this.file, { throwIfNoEntry: false })?.isFile() === true;
  }

  /** Makes the empty file; throws when something is at its path. */
  create(): void {
    closeSync(openSync(this.file, "wx", 0o600));
  }

  remove(): void {
    removeFile(this.file);
  }

  /** What the program wrote so far; one that refuses writes an answer of another kind, or nothing. */
  read(): Found {
    const held = readPrivateResult(this.file);
    if (held === null) return { state: "refused" };
    let answer: unknown;
    try {
      answer = JSON.parse(held.text);
    } catch {
      return { state: "waiting" };
    }
    const { botobEnrollment } = this.host;
    const name = botobEnrollment.nameOf(this.hostSessionId);
    if (!isObject(answer) || answer.version !== 2 || answer.result !== "enrollment" || answer.host_app !== botobEnrollment.hostApp ||
        answer.session_id !== this.hostSessionId || answer.name !== name || answer.bound !== true || !isBotobEnrollmentNonce(answer.binding_ref)) {
      return { state: "refused" };
    }
    return { state: "bound", name, bindingRef: answer.binding_ref, verifiedAt: held.writtenAt.toISOString() };
  }
}

/** The answer files this attempt can have, one for each host whose chats register this way. */
export function directEnrollmentAnswers(managedDir: string, hostSessionId: string, nonce: string, adapters: readonly HostAdapter[]): EnrollmentAnswer[] {
  return adapters.flatMap(({ id, botobEnrollment }) => (botobEnrollment === undefined ? [] : [new EnrollmentAnswer(managedDir, { id, botobEnrollment }, hostSessionId, nonce)]));
}

/** Records the binding for the session while it is still an eligible one; `busy` when the record cannot be written now. */
export function recordEnrollmentAnswer(projectDir: string, { host, hostSessionId }: EnrollmentAnswer, { name, bindingRef, verifiedAt }: Bound): boolean | "busy" {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return false;
    const { store } = opened;
    try {
      const session = eligibleSession(store, { projectDir, hostSessionId }, host.id);
      return session !== null && store.botobDelivery.saveBinding({ sessionId: session.id, hostSessionId, name, bindingRef, scope: projectDir, verifiedAt });
    } finally {
      store.close();
    }
  } catch {
    return "busy";
  }
}
