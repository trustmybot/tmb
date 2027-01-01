import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, type Stats, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sharedBotobProgram } from "../updates/index.ts";
import { botobProgramIdentity, botobServiceIdentity, withBotobWriterLock } from "./botob-runtime.ts";
import { isBotobName } from "./botob-service.ts";

type Artifact = { data: string; sha256: string };
declare const TMB_BOTOB_ENROLLMENT_HELPER: Artifact | undefined;

type EnrollmentAddress = { managedDir: string; sessionId: string; scope: string; botobHome: string };
export type BotobEnrollmentAttempt = { nonce: string; occurredMs: number };
type EnrollmentHandoff = EnrollmentAddress & {
  rollout: string;
  home: string;
  executable: string;
  event: "SessionStart" | "UserPromptSubmit";
  occurredMs: number;
};
/** `maxBytes` is the most UTF-8 bytes of posts BoToB may give. */
type GroupPostsHandoff = Omit<EnrollmentHandoff, "event"> & { maxBytes: number };
type EnrollmentResult = BotobEnrollmentAttempt & {
  version: 2;
  botobHome: string;
  scope: string;
  sessionId: string;
  name: string;
  bindingRef: string;
};

const EXECUTABLE = "tmb-codex-enrollment";
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const RESULT_MAX_AGE_MS = 5 * 60_000;
const MAX_RESULT_BYTES = 16 * 1024;
const HEX_REFERENCE = /^[0-9a-f]{32}$/;
const MAX_ARTIFACT_BYTES = 512 * 1024;
const MAX_HANDOFF_BYTES = 16 * 1024;
const HANDOFF_FILE = /^[0-9a-f]{32}\.handoff(?:\.claimed)?$/;
/** Well past the 10 seconds for which the helper takes a handoff. */
const HANDOFF_KEPT_MS = 60_000;
/** What makes an invocation of the helper and its handoff one for group posts. native/botob-enrollment/main.m has the same word; a registration has none. */
const GROUP_POSTS_PURPOSE = "group-posts";

export const isBotobEnrollmentSession = (id: string): boolean => SESSION.test(id);
export const isBotobEnrollmentNonce = (value: unknown): value is string =>
  typeof value === "string" && value.length === 32 && HEX_REFERENCE.test(value);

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

export function removeFile(file: string): void {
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

function enrollmentDirectory(managedDir: string, name: string, create: boolean): string {
  privateDirectory(managedDir, create);
  const authority = path.join(managedDir, "enrollment");
  privateDirectory(authority, create);
  const folder = path.join(authority, name);
  privateDirectory(folder, create);
  return folder;
}

export const enrollmentResultsDirectory = (managedDir: string, create = false): string => enrollmentDirectory(managedDir, "results", create);

/** Where tmb keeps the registrations that did not succeed and when each chat last started, one file a chat for each. */
export const enrollmentRefusalsDirectory = (managedDir: string, create = false): string => enrollmentDirectory(managedDir, "refusals", create);

/** The empty file by which tmb remembers that the owner approved enrollment, beside the project's service credential. */
export const enrollmentMarker = (credentialFile: string): string => credentialFile + ".enrollment";

export function isEnrollmentApproval(info: Stats): boolean {
  return info.isFile() && info.uid === process.geteuid?.() && (info.mode & 0o7777) === 0o600
    && info.nlink === 1 && info.size === 0;
}

/** Whether the owner approved that Codex chats of the project at `scope` register. */
export function isEnrollmentApproved(managedDir: string, scope: string, botobHome: string): boolean {
  const identity = botobServiceIdentity(managedDir, scope, botobHome);
  if (!identity) return false;
  privateDirectory(path.dirname(identity.credentialFile));
  const marker = lstatSync(enrollmentMarker(identity.credentialFile), { throwIfNoEntry: false });
  return marker !== undefined && isEnrollmentApproval(marker);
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

/** Removes the handoffs that no helper took while it still could, such as when the hook was stopped. */
function removeStaleHandoffs(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (!HANDOFF_FILE.test(name)) continue;
    const file = path.join(folder, name);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info !== undefined && Date.now() - info.mtimeMs > HANDOFF_KEPT_MS) removeFile(file);
  }
}

/** `posts` makes it a handoff for group posts, which the helper refuses as one for a registration, and the other way round. */
function handoffTo(
  input: EnrollmentHandoff, materialize: typeof materializeBotobEnrollmentHelper, posts?: { maxBytes: number },
): { helper: string; args: string[]; file: string } | null {
  const { managedDir, executable, scope, sessionId, occurredMs, event, home, botobHome, rollout } = input;
  try {
    if (!isBotobEnrollmentSession(sessionId) || !isFreshBotobEnrollment(occurredMs) ||
        (event !== "SessionStart" && event !== "UserPromptSubmit") ||
        !samePath(rollout) || executable !== sharedBotobProgram(home) || botobProgramIdentity(home) === null ||
        !isEnrollmentApproved(managedDir, scope, botobHome)) return null;

    const data = JSON.stringify({ event, sessionId, scope, executable, occurredMs, botobHome, rollout, ...(posts && { purpose: GROUP_POSTS_PURPOSE, maxBytes: posts.maxBytes }) });
    if (Buffer.byteLength(data) > MAX_HANDOFF_BYTES) return null;
    const helper = materialize(managedDir);
    if (helper !== path.join(managedDir, "enrollment", EXECUTABLE) ||
        !samePath(helper) || !isFreshBotobEnrollment(occurredMs)) return null;

    const nonce = randomBytes(16).toString("hex");
    const folder = enrollmentResultsDirectory(managedDir);
    removeStaleHandoffs(folder);
    const file = path.join(folder, nonce + ".handoff");
    writeEnrollmentHandoff(file, data);
    return { helper, file, args: [helper, event, sessionId, scope, executable, String(occurredMs), nonce, ...(posts ? [GROUP_POSTS_PURPOSE, String(posts.maxBytes)] : [])] };
  } catch {
    return null;
  }
}

/** Preserve the verified hook's process lineage on exec. */
export function botobEnrollmentHandoff(
  input: EnrollmentHandoff, materialize = materializeBotobEnrollmentHelper,
): { helper: string; args: string[] } | null {
  const next = handoffTo(input, materialize);
  return next && { helper: next.helper, args: next.args };
}

/** As botobEnrollmentHandoff, for the helper to start BoToB for the chat's unread group posts at a prompt; `file` is the handoff, to remove when the helper never starts. */
export const botobGroupPostsHandoff = ({ maxBytes, ...input }: GroupPostsHandoff, materialize = materializeBotobEnrollmentHelper) =>
  handoffTo({ ...input, event: "UserPromptSubmit" }, materialize, { maxBytes });

function enrollmentResultFile({ managedDir, sessionId, scope, botobHome }: EnrollmentAddress): string {
  const dir = enrollmentResultsDirectory(managedDir);
  if (!samePath(scope) || !path.isAbsolute(botobHome) || path.resolve(botobHome) !== botobHome || botobHome.includes("\0")) {
    throw new Error("The enrollment directory does not match its scope.");
  }
  return path.join(dir, `${sessionId}-${sha256(scope + "\0" + botobHome)}.json`);
}

export function hasBotobEnrollmentResult(address: EnrollmentAddress, attempt: BotobEnrollmentAttempt): boolean {
  if (!isBotobEnrollmentSession(address.sessionId)) return false;
  try {
    const file = enrollmentResultFile(address);
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return false;
    const result = readEnrollmentResult(file, address);
    return result?.nonce === attempt.nonce && result.occurredMs === attempt.occurredMs;
  } catch {
    return false;
  }
}

/** The text of a small file that only this user can read, and when it was last written; null for any other file. */
export function readPrivateResult(file: string): { text: string; writtenAt: Date } | null {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || (info.mode & 0o7777) !== 0o600 ||
        info.nlink !== 1 || info.size > MAX_RESULT_BYTES) return null;
    const bytes = Buffer.alloc(MAX_RESULT_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    return length === info.size ? { text: bytes.toString("utf8", 0, length), writtenAt: info.mtime } : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readEnrollmentResult(file: string, { sessionId, scope, botobHome }: EnrollmentAddress): EnrollmentResult | null {
  try {
    const held = readPrivateResult(file);
    if (held === null) return null;
    const value = JSON.parse(held.text) as EnrollmentResult;
    const age = Date.now() - value?.occurredMs;
    if (value?.version !== 2 || value.sessionId !== sessionId || value.scope !== scope || value.botobHome !== botobHome ||
        !isBotobName(value.name) || !isBotobEnrollmentNonce(value.bindingRef) ||
        !isBotobEnrollmentNonce(value.nonce) || !Number.isSafeInteger(value.occurredMs) ||
        age < 0 || age > RESULT_MAX_AGE_MS) return null;
    return value;
  } catch {
    return null;
  }
}

export function takeBotobEnrollmentResult(address: EnrollmentAddress, attempt?: BotobEnrollmentAttempt): EnrollmentResult | null {
  if (!isBotobEnrollmentSession(address.sessionId)) return null;
  try {
    const file = enrollmentResultFile(address);
    if (!lstatSync(file, { throwIfNoEntry: false })) return null;
    return withBotobWriterLock(address.botobHome, () => {
      const result = readEnrollmentResult(file, address);
      if (result !== null && attempt !== undefined &&
          (result.nonce !== attempt.nonce || result.occurredMs !== attempt.occurredMs)) return null;
      unlinkSync(file);
      return result;
    }) ?? null;
  } catch {
    return null;
  }
}
