// The optional name of a planner session in BoToB, a separate local messenger (docs/architecture/COMMUNICATION.md,
// "An optional name in BoToB"): who may have one, the one ask, and the proof that the session holds it. No message goes through BoToB.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PLANNER_ROLE, type Session, type Store } from "../record/index.ts";
import { botobOn, hostRole, readSettings } from "../workspace/index.ts";
import type { ListedSession } from "./addresses.ts";
import { textSize, type TextUnit } from "./fit.ts";

/** The installed BoToB client. Neither call throws, and each ends within a limit of its own. */
export type BotobClient = {
  /** Whether a client is installed whose version tmb was checked with. */
  ready(): boolean;
  /** Whether that client says that the host's session `hostSessionId` holds the confirmed name `address`; false for any doubt. */
  holds(address: string, hostSessionId: string): boolean;
};

/** What a main agent's prompt says of its session for a name in BoToB; a host that supports none gives nothing. */
export type BotobPrompt = {
  readonly client: BotobClient;
  /** Someone can answer in the run. */
  readonly attended: boolean;
  /** The environment names a role tmb started, whichever session it was for, or a local planner session. */
  readonly startNamed: boolean;
  /** The environment holds the session variable of another host too, so whose session the client would see is unclear. */
  readonly otherHostSession: boolean;
  /** The host's own id for the session as the environment has it, undefined when it has none. */
  readonly environmentSession?: string;
  /** Whether the host says that the session is a chat of the user's on a supported surface. Asked last, as it may read a file. */
  readonly supportedSurface: () => boolean;
};

/** The most times tmb asks the client whether a session holds its name. */
export const BOTOB_CHECKS_MAX = 5;

/** What tmb keeps of a session it asked: when, the checks begun since, and when one proved the name. */
type Asked = { asked_at: string; checks: number; proven_at: string | null };

/** The name a session asks for: its record's id, so it stays through a resume and no two sessions of any project share it. */
export const botobAddress = (sessionId: string): string => `tmb-${sessionId.toLowerCase()}`;

const stateFile = (store: Store, sessionId: string): string => path.join(store.folder, "botob", `${sessionId}.json`);

const isTime = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));

/** What is kept of the session: null when it was never asked, "unreadable" for a file that does not say, which still counts as asked. */
function askedOf(store: Store, sessionId: string): Asked | "unreadable" | null {
  try {
    const { asked_at, checks, proven_at } = JSON.parse(readFileSync(stateFile(store, sessionId), "utf8")) as Record<string, unknown>;
    return isTime(asked_at) && Number.isInteger(checks) && (checks as number) >= 0 && (proven_at === null || isTime(proven_at)) ? { asked_at, checks: checks as number, proven_at } : "unreadable";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "unreadable";
  }
}

/** Changes what is kept of a session that is asked and unproven, one process at a time; whether it did. */
function changeAsked(store: Store, sessionId: string, change: (asked: Asked) => Asked | null): boolean {
  return store.transaction(() => {
    const asked = askedOf(store, sessionId);
    const next = asked === null || asked === "unreadable" || asked.proven_at !== null ? null : change(asked);
    if (next === null) return false;
    const file = stateFile(store, sessionId);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(next));
    renameSync(temp, file);
    return true;
  });
}

/** Whether the session may have a name, by what the record and the environment say; its surface is asked apart. Anything unknown is a no. */
function isMainPlanner(store: Store, session: Session, { attended, startNamed, otherHostSession, environmentSession }: BotobPrompt, runner: string | undefined): boolean {
  return (
    attended &&
    !startNamed &&
    !otherHostSession &&
    runner === undefined &&
    (environmentSession === undefined || environmentSession === session.hostSessionId) &&
    hostRole(store, session.host) === PLANNER_ROLE &&
    session.endedAt === null &&
    session.parentId === null &&
    store.sessions.isPlannerSession(session.id)
  );
}

const askText = (address: string): string =>
  `The user turned on \`botob\` in tmb's settings, so this session may take a name in BoToB, a separate local messenger. Run \`btb join ${address}\` once, as a plain foreground shell command of your own, not a subagent's. If it is refused or fails, go on with the work: no retry, no other name, no \`--replace\`, and no step outside a sandbox or a permission for it. Messages between planner sessions still go through \`session_message\`.`;

/** Asks the session once: the text, or nothing when it does not fit, no checked client is there, or another hook asked first. */
function ask(store: Store, session: Session, client: BotobClient, budget: number | undefined, unit: TextUnit): string {
  const text = askText(botobAddress(session.id));
  if ((budget !== undefined && textSize(text, unit) > budget) || !client.ready()) return "";
  const file = stateFile(store, session.id);
  mkdirSync(path.dirname(file), { recursive: true });
  const asked: Asked = { asked_at: new Date().toISOString(), checks: 0, proven_at: null };
  // Fails when the file is there, so of several hooks at once only one asks.
  writeFileSync(file, JSON.stringify(asked), { flag: "wx" });
  return text;
}

/** Asks the client whether the session holds its name. The check is counted before it runs, so one that is killed counts too. */
function prove(store: Store, session: Session, client: BotobClient): void {
  const begun = changeAsked(store, session.id, (asked) => (asked.checks >= BOTOB_CHECKS_MAX ? null : { ...asked, checks: asked.checks + 1 }));
  if (begun && client.holds(botobAddress(session.id), session.hostSessionId)) changeAsked(store, session.id, (asked) => ({ ...asked, proven_at: new Date().toISOString() }));
}

/**
 * What a planner's session is told of BoToB before its turn: the one ask, or nothing. A session asked before is checked instead, until
 * it is proven or its checks are used up. The setting is read first, so nothing else runs while it is off. `session` is the record's id
 * of a session that claimed no run. Never throws.
 */
export function botobTurn(store: Store, sessionId: string | null, prompt: BotobPrompt | undefined, runner: string | undefined, budget?: number, unit: TextUnit = "characters"): string {
  try {
    if (sessionId === null || prompt === undefined || !botobOn(readSettings(store))) return "";
    const session = store.getSession(sessionId);
    if (session === null || !isMainPlanner(store, session, prompt, runner)) return "";
    const asked = askedOf(store, sessionId);
    const settled = asked === "unreadable" || (asked !== null && (asked.proven_at !== null || asked.checks >= BOTOB_CHECKS_MAX));
    if (settled || !prompt.supportedSurface()) return "";
    if (asked === null) return ask(store, session, prompt.client, budget, unit);
    prove(store, session, prompt.client);
    return "";
  } catch {
    return "";
  }
}

/** Where a session stands with BoToB: asked is an attempt alone, and only the client's own yes makes it proven. */
export type BotobStanding = { state: "not_asked" } | { state: "asked" } | { state: "proven"; proven_at: string };

function standingOf(store: Store, sessionId: string): BotobStanding {
  const asked = askedOf(store, sessionId);
  if (asked === null) return { state: "not_asked" };
  return asked === "unreadable" || asked.proven_at === null ? { state: "asked" } : { state: "proven", proven_at: asked.proven_at };
}

/** The listed sessions, each with its standing while the setting is on; as they are while it is off or cannot be read. */
export function withBotob(store: Store, listed: readonly ListedSession[]): (ListedSession & { botob?: BotobStanding })[] {
  try {
    if (!botobOn(readSettings(store))) return [...listed];
  } catch {
    return [...listed];
  }
  const ids = new Map(store.sessions.plannerSessions().map(({ id, name }) => [name, id]));
  return listed.map((session) => {
    const id = ids.get(session.address);
    return id === undefined ? session : { ...session, botob: standingOf(store, id) };
  });
}
