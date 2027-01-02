// What tmb keeps of a chat beside the record, in two small private files in tmb's state folder: the moment of its latest start, and its
// registration in BoToB that did not succeed, so that the next tries are spaced out instead of costing each prompt the same again. Each
// file is written whole, and they are apart so that a refusal written during a new start cannot put the moment of the one before back.
// A file that cannot be read or written holds no try back.
import { randomUUID } from "node:crypto";
import { lstatSync, lutimesSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { SessionFacts, Store } from "../../engine/index.ts";
import { enrollmentRefusalsDirectory, isBotobEnrollmentSession, readPrivateResult, removeFile } from "./botob-enrollment-helper.ts";
import { BOTOB_PROBLEMS } from "./botob-runtime.ts";

/** The failures in a row after which tmb waits: the first prompt of a fork can be refused and its second one work. */
const FAILURES_BEFORE_WAIT = 2;
/** From one try to the next once tmb waits. */
const RETRY_INTERVAL_MS = 60 * 60_000;
/** An entry that no try touched for so long is of a chat that ended, and holds nothing back any more. */
const ENTRY_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

/** Each reason a registration did not succeed, in plain words. The states of the shared program come first, then what tmb found, then the codes BoToB answers. */
const REASONS = {
  ...BOTOB_PROBLEMS,
  capability_missing: "The BoToB at `~/.local/bin/btb` cannot register this host's chats for tmb yet.",
  chat_unproven: "tmb could not prove that this is a main chat the user opened.",
  out_of_time: "tmb's checks took longer than a hook may hold the chat.",
  no_answer: "tmb got no answer from BoToB, such as when it was stopped.",
  not_recorded: "BoToB registered the chat, but tmb could not write that to its record.",
  name_moved: "The name that BoToB gave the chat belongs to a newer chat now.",
  refused: "BoToB refused the chat, and gave no reason that tmb knows.",
  invalid_arguments: "BoToB did not understand tmb's request.",
  session_unverified: "BoToB could not verify the chat as a main chat the user opened. Some versions of BoToB also say so of one whose agent works in a subfolder.",
  enrollment_disabled: "BoToB does not take chats of the folder that the agent worked in, which may be another than the one the chat was opened in.",
  binding_conflict: "The chat's BoToB name is bound to another place, such as an earlier process of the same chat.",
  store_unavailable: "BoToB could not open or make its store. Check that its data folder (`~/.btb`, unless `BTB_HOME` names another) is yours, that you can write to it, and that it holds only BoToB's files.",
  server_unavailable: "BoToB's server did not answer it.",
} satisfies Record<string, string>;

export type RefusalReason = keyof typeof REASONS;
/** `program` is the identity of the shared program's file at the try, null without a usable one. */
export type KeptRefusal = { sessionId: string; count: number; at: number; reason: RefusalReason; program: string | null };

const isReason = (value: unknown): value is RefusalReason => typeof value === "string" && Object.hasOwn(REASONS, value);

export const refusalText = ({ reason }: KeptRefusal): string => REASONS[reason];

/** The reason for an error code BoToB answered; whatever else it wrote is not kept. */
export const refusalReasonOf = (code: unknown): RefusalReason => (isReason(code) ? code : "refused");

/** When the session last started by the record: its newest event that made it open. A start of one still open there, as after a crash, leaves none. */
function recordedStartOf(store: Store, { id, startedAt }: SessionFacts): string {
  return store.history(id).filter(({ data }) => data.ended_at === null).map(({ at }) => at).toSorted().at(-1) ?? startedAt;
}

/**
 * When the chat last started, by the record or by what its start hook kept, and whether the record holds a registration of it for the
 * project at `scope` made since. The prompt hook, the completion and doctor all go by this.
 */
export function registrationOf(store: Store, session: SessionFacts, scope: string, managedDir: string): { startedAt: string; isConfirmed: boolean } {
  const recorded = recordedStartOf(store, session);
  const kept = new ChatRefusal(managedDir, session.host, session.hostSessionId).latestStart() ?? recorded;
  const startedAt = kept > recorded ? kept : recorded;
  const binding = store.botobDelivery.getBinding(session.id);
  return { startedAt, isConfirmed: binding !== null && binding.hostSessionId === session.hostSessionId && binding.scope === scope && binding.verifiedAt >= startedAt };
}

type Standing = { program: string | null; startedAt: string; now: number };

/** Whether what was kept still counts: a start of the chat since, another program, or a clock that went back ends the row of failures. */
function stillCounts({ at, program }: KeptRefusal, standing: Standing): boolean {
  return program === standing.program && at <= standing.now && Date.parse(standing.startedAt) <= at;
}

/** The time before which tmb makes no other try at a prompt; null when it may try now. */
export function waitsUntil(kept: KeptRefusal | null, standing: Standing): number | null {
  if (kept === null || !stillCounts(kept, standing) || kept.count < FAILURES_BEFORE_WAIT) return null;
  const until = kept.at + RETRY_INTERVAL_MS;
  return until > standing.now ? until : null;
}

/** How many failures in a row there are if the try made now fails too. */
export const failuresWithThis = (kept: KeptRefusal | null, standing: Standing): number => (kept !== null && stillCounts(kept, standing) ? kept.count + 1 : 1);

const isMoment = (value: unknown): value is number => Number.isSafeInteger(value) && !Number.isNaN(new Date(value as number).getTime());

/** The kept refusal of one chat, and the moment of its latest start. No method throws. */
export class ChatRefusal {
  constructor(private readonly managedDir: string, private readonly host: string, private readonly sessionId: string) {}

  read(): KeptRefusal | null {
    const { count, at, reason, program } = this.held(this.refusalName);
    return Number.isSafeInteger(count) && (count as number) > 0 && Number.isSafeInteger(at) && isReason(reason) && (program === null || typeof program === "string")
      ? { sessionId: this.sessionId, count: count as number, at: at as number, reason, program } : null;
  }

  /** When the chat's start hook last ran, as the record writes times; null when that is not kept. */
  latestStart(): string | null {
    const { started } = this.held(this.startName);
    return isMoment(started) ? new Date(started).toISOString() : null;
  }

  /** Keeps the moment of a start of the chat, which ends the confirmation of a registration made before it. */
  keepStart(started: number): void {
    this.write(this.startName, { started });
  }

  keep(refusal: Omit<KeptRefusal, "sessionId">): void {
    this.touchStart();
    this.write(this.refusalName, refusal);
  }

  private get refusalName(): string {
    return `${this.sessionId}.${this.host}.json`;
  }

  private get startName(): string {
    return `${this.sessionId}.${this.host}.start.json`;
  }

  /** What a file of this chat holds; empty when it cannot be used. */
  private held(name: string): Record<string, unknown> {
    try {
      const held = readPrivateResult(this.fileIn(enrollmentRefusalsDirectory(this.managedDir), name));
      const value = held === null ? null : JSON.parse(held.text) as Record<string, unknown> | null;
      return value?.sessionId === this.sessionId ? value : {};
    } catch {
      return {};
    }
  }

  private write(name: string, value: object): void {
    let temporary: string | undefined;
    try {
      const folder = enrollmentRefusalsDirectory(this.managedDir, true);
      const file = this.fileIn(folder, name);
      temporary = `${file}.${randomUUID()}`;
      writeFileSync(temporary, JSON.stringify({ sessionId: this.sessionId, ...value }), { flag: "wx", mode: 0o600 });
      renameSync(temporary, file);
      temporary = undefined;
      removeOldEntries(folder);
    } catch {
      if (temporary !== undefined) removeFile(temporary);
    }
  }

  /** A chat with tries is not one that ended, so the moment of its start must not grow old and be removed. */
  private touchStart(): void {
    try {
      const now = new Date();
      lutimesSync(this.fileIn(enrollmentRefusalsDirectory(this.managedDir), this.startName), now, now);
    } catch {
      // No start is kept.
    }
  }

  /** Names why the try made at `at` failed, unless a later try has taken its place. */
  explain(at: number, reason: RefusalReason): void {
    const kept = this.read();
    if (kept?.at === at && kept.reason !== reason) this.keep({ ...kept, reason });
  }

  /** Forgets the refusal; the moment of the latest start stays. */
  clear(): void {
    try {
      const folder = enrollmentRefusalsDirectory(this.managedDir);
      removeFile(this.fileIn(folder, this.refusalName));
      removeOldEntries(folder);
    } catch {
      // No folder, so nothing is kept.
    }
  }

  private fileIn(folder: string, name: string): string {
    if (!isBotobEnrollmentSession(this.sessionId)) throw new Error("Invalid BoToB session");
    return path.join(folder, name);
  }
}

function removeOldEntries(folder: string): void {
  const oldest = Date.now() - ENTRY_MAX_AGE_MS;
  for (const name of readdirSync(folder)) {
    const file = path.join(folder, name);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (info?.isFile() && info.mtimeMs < oldest) unlinkSync(file);
  }
}
