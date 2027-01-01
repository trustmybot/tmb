// The answer of a shared program that took the place of tmb's hook: a private file of one attempt, which the program writes as its
// standard output and a process of tmb's own reads afterwards, so none of it reaches the chat.
import { Database } from "bun:sqlite";
import { closeSync, lstatSync, openSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { openProjectStore, projectDbPath, SCHEMA_VERSION, Store } from "../../engine/index.ts";
import { enrollmentResultsDirectory, isBotobEnrollmentNonce, isBotobEnrollmentSession, readPrivateResult, removeFile } from "./botob-enrollment-helper.ts";
import { eligibleSession, type EnrollmentContext } from "./botob-lifecycle.ts";
import { type RefusalReason, refusalReasonOf, registrationOf } from "./botob-refusals.ts";
import { isBotobName } from "./botob-service.ts";

type DirectHost = Pick<HostAdapter, "id"> & { botobEnrollment: NonNullable<HostAdapter["botobEnrollment"]> };
type Bound = { state: "bound"; name: string; bindingRef: string; verifiedAt: string };
type Found = { state: "waiting" } | { state: "refused"; reason: RefusalReason } | Bound;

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
    if (held === null) return { state: "refused", reason: "no_answer" };
    let answer: unknown;
    try {
      answer = JSON.parse(held.text);
    } catch {
      return { state: "waiting" };
    }
    if (!isObject(answer) || answer.version !== 2 || answer.result !== "enrollment" || answer.host_app !== this.host.botobEnrollment.hostApp ||
        answer.session_id !== this.hostSessionId || !isBotobName(answer.name) || answer.bound !== true || !isBotobEnrollmentNonce(answer.binding_ref)) {
      return { state: "refused", reason: refusalReasonOf(isObject(answer) && answer.result === "error" ? answer.error : undefined) };
    }
    return { state: "bound", name: answer.name, bindingRef: answer.binding_ref, verifiedAt: held.writtenAt.toISOString() };
  }
}

/** The answer files this attempt can have, one for each host whose chats register this way. */
export function directEnrollmentAnswers(managedDir: string, hostSessionId: string, nonce: string, adapters: readonly HostAdapter[]): EnrollmentAnswer[] {
  return adapters.flatMap(({ id, botobEnrollment }) => (botobEnrollment === undefined ? [] : [new EnrollmentAnswer(managedDir, { id, botobEnrollment }, hostSessionId, nonce)]));
}

/**
 * The session a try is for. The hook makes a try only when the running host was opened in the project's own folder, which is the other
 * proof for a session that a prompt recorded with no launch folder.
 */
const eligibleDirectSession = (store: Store, context: EnrollmentContext, host: string) => eligibleSession(store, context, host, true);

/** The chat as the record holds it now, read only, so a record that is busy or of another shape is no wait and no upgrade; null when it holds no eligible session. */
export function readDirectChat(context: EnrollmentContext, host: string, managedDir: string): ReturnType<typeof registrationOf> | null {
  let db: Database | undefined;
  try {
    db = new Database(projectDbPath(context.projectDir), { readonly: true });
    if ((db.query("PRAGMA user_version").get() as { user_version: number }).user_version !== SCHEMA_VERSION) return null;
    const store = new Store(db);
    const session = eligibleDirectSession(store, context, host);
    return session === null ? null : registrationOf(store, session, context.projectDir, managedDir);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Records the binding for the session while it is still an eligible one; `busy` when the record cannot be written now, `name_moved` when a newer chat has the name. */
export function recordEnrollmentAnswer(projectDir: string, { host, hostSessionId }: EnrollmentAnswer, { name, bindingRef, verifiedAt }: Bound): "saved" | "busy" | "name_moved" | "not_recorded" {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return "not_recorded";
    const { store } = opened;
    try {
      const session = eligibleDirectSession(store, { projectDir, hostSessionId }, host.id);
      if (session === null) return "not_recorded";
      const binding = { sessionId: session.id, hostSessionId, name, bindingRef, scope: projectDir, verifiedAt };
      if (store.botobDelivery.saveBinding(binding)) return "saved";
      return store.botobDelivery.isNameHeldSince(binding) ? "name_moved" : "not_recorded";
    } finally {
      store.close();
    }
  } catch {
    return "busy";
  }
}
