// What tmb keeps of a chat's registration in BoToB that did not succeed, so that the next tries are spaced out instead of costing each
// prompt the same again. One small private file a chat, in tmb's state folder; one that cannot be read or written holds no try back.
import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Session, Store } from "../../engine/index.ts";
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
  store_missing: "BoToB has no store yet, which its first use makes.",
  chat_unproven: "tmb could not prove that this is a main chat the user opened.",
  out_of_time: "tmb's checks took longer than a hook may hold the chat.",
  no_answer: "tmb got no answer from BoToB, such as when it was stopped.",
  not_recorded: "BoToB registered the chat, but tmb could not write that to its record.",
  refused: "BoToB refused the chat, and gave no reason that tmb knows.",
  invalid_arguments: "BoToB did not understand tmb's request.",
  session_unverified: "BoToB could not verify that this is a main chat the user opened in this folder.",
  enrollment_disabled: "BoToB does not take chats of this folder.",
  binding_conflict: "The chat's BoToB name is bound to another place, such as an earlier process of the same chat.",
  store_unavailable: "BoToB could not use its store.",
  server_unavailable: "BoToB's server did not answer it.",
} satisfies Record<string, string>;

export type RefusalReason = keyof typeof REASONS;
/** `program` is the identity of the shared program's file at the try, null without a usable one. */
export type KeptRefusal = { sessionId: string; count: number; at: number; reason: RefusalReason; program: string | null };

const isReason = (value: unknown): value is RefusalReason => typeof value === "string" && Object.hasOwn(REASONS, value);

export const refusalText = ({ reason }: KeptRefusal): string => REASONS[reason];

/** The reason for an error code BoToB answered; whatever else it wrote is not kept. */
export const refusalReasonOf = (code: unknown): RefusalReason => (isReason(code) ? code : "refused");

/** When the session last started: its newest event that made it open. */
export function lastStartOf(store: Store, { id, startedAt }: Session): string {
  return store.history(id).filter(({ data }) => data.ended_at === null).map(({ at }) => at).toSorted().at(-1) ?? startedAt;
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

/** The kept refusal of one chat. No method throws. */
export class ChatRefusal {
  constructor(private readonly managedDir: string, private readonly host: string, private readonly sessionId: string) {}

  read(): KeptRefusal | null {
    try {
      const held = readPrivateResult(this.fileIn(enrollmentRefusalsDirectory(this.managedDir)));
      if (held === null) return null;
      const { sessionId, count, at, reason, program } = JSON.parse(held.text) as Record<keyof KeptRefusal, unknown>;
      return sessionId === this.sessionId && Number.isSafeInteger(count) && (count as number) > 0 && Number.isSafeInteger(at) && isReason(reason) &&
        (program === null || typeof program === "string") ? { sessionId, count: count as number, at: at as number, reason, program } : null;
    } catch {
      return null;
    }
  }

  keep(refusal: Omit<KeptRefusal, "sessionId">): void {
    let temporary: string | undefined;
    try {
      const folder = enrollmentRefusalsDirectory(this.managedDir, true);
      const file = this.fileIn(folder);
      temporary = `${file}.${randomUUID()}`;
      writeFileSync(temporary, JSON.stringify({ sessionId: this.sessionId, ...refusal }), { flag: "wx", mode: 0o600 });
      renameSync(temporary, file);
      temporary = undefined;
      removeOldEntries(folder);
    } catch {
      if (temporary !== undefined) removeFile(temporary);
    }
  }

  /** Names why the try made at `at` failed, unless a later try has taken its place. */
  explain(at: number, reason: RefusalReason): void {
    const kept = this.read();
    if (kept?.at === at && kept.reason !== reason) this.keep({ ...kept, reason });
  }

  clear(): void {
    try {
      const folder = enrollmentRefusalsDirectory(this.managedDir);
      removeFile(this.fileIn(folder));
      removeOldEntries(folder);
    } catch {
      // No folder, so nothing is kept.
    }
  }

  private fileIn(folder: string): string {
    if (!isBotobEnrollmentSession(this.sessionId)) throw new Error("Invalid BoToB session");
    return path.join(folder, `${this.sessionId}.${this.host}.json`);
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
