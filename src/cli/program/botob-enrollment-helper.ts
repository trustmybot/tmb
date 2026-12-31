import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { botobServiceIdentity } from "./botob-runtime.ts";

type Artifact = { data: string; sha256: string };
declare const TMB_BOTOB_ENROLLMENT_HELPER: Artifact | undefined;

type EnrollmentAddress = { managedDir: string; sessionId: string; scope: string };
type EnrollmentHandoff = EnrollmentAddress & {
  botobHome: string;
  rollout: string;
  executable: string;
  event: "SessionStart" | "UserPromptSubmit";
  occurredMs: number;
};
type EnrollmentResult = {
  version: 1;
  scope: string;
  sessionId: string;
  name: string;
  bindingRef: string;
  occurredMs: number;
};

const EXECUTABLE = "tmb-codex-enrollment";
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const ENROLLMENT_BINDING_REFERENCE = /^[0-9a-f]{32}$/;
const MAX_ARTIFACT_BYTES = 512 * 1024;
const MAX_HANDOFF_BYTES = 16 * 1024;

export const isBotobEnrollmentSession = (id: string): boolean => SESSION.test(id);

export function isFreshBotobEnrollment(occurredMs: number): boolean {
  const age = Date.now() - occurredMs;
  return Number.isSafeInteger(occurredMs) && age >= 0 && age <= 10_000;
}

const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const samePath = (value: string): boolean => path.isAbsolute(value) && realpathSync(value) === value;

function privateDirectory(dir: string, create = false): void {
  if (create) mkdirSync(dir, { mode: 0o700, recursive: true });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) || !samePath(dir)) {
    throw new Error("The managed enrollment directory is unavailable.");
  }
}

function verifiedArtifact(executable: string, expected: string): boolean {
  const info = lstatSync(executable, { throwIfNoEntry: false });
  if (!info?.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700 ||
      info.size > MAX_ARTIFACT_BYTES) return false;
  const fd = openSync(executable, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    return opened.isFile() && opened.ino === info.ino && opened.dev === info.dev && sha256(readFileSync(fd)) === expected;
  } finally {
    closeSync(fd);
  }
}

function removeFile(file: string): void {
  try { unlinkSync(file); } catch { /* Another process may have consumed it. */ }
}

export function materializeBotobEnrollmentHelper(managedDir: string): string | null {
  if (process.platform !== "darwin" || typeof TMB_BOTOB_ENROLLMENT_HELPER === "undefined") return null;
  try {
    const { data, sha256: expected } = TMB_BOTOB_ENROLLMENT_HELPER;
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.length > MAX_ARTIFACT_BYTES || !HASH.test(expected) || sha256(bytes) !== expected) return null;
    privateDirectory(managedDir);
    const home = path.join(managedDir, "enrollment");
    privateDirectory(home, true);
    privateDirectory(path.join(home, "results"), true);
    const executable = path.join(home, EXECUTABLE);
    if (verifiedArtifact(executable, expected)) return executable;
    const temporary = path.join(home, `.helper-${randomUUID()}`);
    try {
      writeFileSync(temporary, bytes, { mode: 0o700, flag: "wx" });
      if (!verifiedArtifact(temporary, expected)) return null;
      renameSync(temporary, executable);
      return verifiedArtifact(executable, expected) ? executable : null;
    } finally {
      removeFile(temporary);
    }
  } catch {
    return null;
  }
}

function enrollmentResultsDirectory(managedDir: string): string {
  privateDirectory(managedDir);
  const authority = path.join(managedDir, "enrollment");
  privateDirectory(authority);
  const results = path.join(authority, "results");
  privateDirectory(results);
  return results;
}

function enrollmentApproved(managedDir: string, scope: string, botobHome: string): boolean {
  const identity = botobServiceIdentity(managedDir, scope, botobHome);
  if (!identity) return false;
  privateDirectory(path.dirname(identity.credentialFile));
  const marker = lstatSync(identity.credentialFile + ".enrollment", { throwIfNoEntry: false });
  return marker !== undefined && marker.isFile() && marker.uid === process.geteuid?.() &&
    (marker.mode & 0o7777) === 0o600 && marker.nlink === 1 && marker.size === 0;
}

function writeEnrollmentHandoff(file: string, data: string): void {
  const fd = openSync(file, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    removeFile(file);
    throw error;
  }
}

/** Preserve the verified hook's process lineage on exec. */
export function botobEnrollmentHandoff(
  input: EnrollmentHandoff, materialize = materializeBotobEnrollmentHelper,
): { helper: string; args: string[] } | null {
  const { managedDir, executable, scope, sessionId, occurredMs, event, botobHome, rollout } = input;
  try {
    if (!isBotobEnrollmentSession(sessionId) || !isFreshBotobEnrollment(occurredMs) ||
        (event !== "SessionStart" && event !== "UserPromptSubmit") ||
        !samePath(rollout) || !samePath(executable) || path.basename(executable) !== "btb" ||
        path.dirname(path.dirname(executable)) !== managedDir || !enrollmentApproved(managedDir, scope, botobHome)) return null;
    privateDirectory(path.dirname(executable));
    const client = lstatSync(executable);
    if (!client.isFile() || client.uid !== process.geteuid?.() || (client.mode & 0o7077) !== 0 ||
        (client.mode & 0o500) !== 0o500) return null;

    const data = JSON.stringify({ event, sessionId, scope, executable, occurredMs, botobHome, rollout });
    if (Buffer.byteLength(data) > MAX_HANDOFF_BYTES) return null;
    const helper = materialize(managedDir);
    if (helper !== path.join(managedDir, "enrollment", EXECUTABLE) ||
        !samePath(helper) || !isFreshBotobEnrollment(occurredMs)) return null;

    const nonce = randomBytes(16).toString("hex");
    writeEnrollmentHandoff(path.join(enrollmentResultsDirectory(managedDir), nonce + ".handoff"), data);
    return { helper, args: [helper, event, sessionId, scope, executable, String(occurredMs), nonce] };
  } catch {
    return null;
  }
}

function enrollmentResultFile({ managedDir, sessionId, scope }: EnrollmentAddress): string {
  const dir = enrollmentResultsDirectory(managedDir);
  if (!samePath(scope)) throw new Error("The enrollment directory does not match its scope.");
  return path.join(dir, `${sessionId}-${sha256(scope)}.json`);
}

export function hasBotobEnrollmentResult(address: EnrollmentAddress): boolean {
  if (!isBotobEnrollmentSession(address.sessionId)) return false;
  try {
    return lstatSync(enrollmentResultFile(address), { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

/** Atomically consumes one verified helper result for the requested session and canonical launch directory. */
export function takeBotobEnrollmentResult({ managedDir, sessionId, scope }: EnrollmentAddress): EnrollmentResult | null {
  if (!isBotobEnrollmentSession(sessionId)) return null;
  let taken: string | undefined;
  try {
    const file = enrollmentResultFile({ managedDir, sessionId, scope });
    const temporary = path.join(path.dirname(file), `.taken-${randomUUID()}`);
    renameSync(file, temporary);
    taken = temporary;
    const fd = openSync(taken, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) || info.size > 4096) return null;
      const value = JSON.parse(readFileSync(fd, "utf8")) as EnrollmentResult;
      const age = Date.now() - value.occurredMs;
      if (value.version !== 1 || value.sessionId !== sessionId || value.scope !== scope || value.name !== `codex-${sessionId}` ||
          typeof value.bindingRef !== "string" || !ENROLLMENT_BINDING_REFERENCE.test(value.bindingRef) ||
          !Number.isSafeInteger(value.occurredMs) || age < 0 || age > 5 * 60_000) return null;
      return { version: 1, scope, sessionId, name: value.name, bindingRef: value.bindingRef, occurredMs: value.occurredMs };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  } finally {
    if (taken) removeFile(taken);
  }
}
