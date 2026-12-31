// Who made a record: the Human, an agent named by its role and the host it ran on, or tmb itself,
// named by the part of tmb that wrote it, for a write no person or agent made (trustmybot/tmb#404).
// An agent also names the host session it acted in, when its host gives one (trustmybot/tmb#63).
import { isId } from "../platform/index.ts";

/** The agent roles tmb ships. A project may create more, each a row in the record. */
export const ROLES = ["planner", "worker", "reviewer"] as const;
export type Role = (typeof ROLES)[number];

export const PLANNER_ROLE = "planner" satisfies Role;
export const WORKER = "worker" satisfies Role;
export const REVIEWER = "reviewer" satisfies Role;

/** How an agent's role is named: lowercase letters, digits and -, starting with a letter. */
const AGENT_ROLE = /^[a-z][a-z0-9-]*$/;

/** A role's name: one tmb ships (the Human, planner, worker, reviewer) or one a project adds. */
export type RoleName = string;

/** The Human: the caller the command line records. */
export const HUMAN_ROLE = "human";

/** Every role tmb ships: the Human and its agent roles. gates' DEFAULT_ROLES gives each of these, and only these, its permissions. */
export const SHIPPED_ROLES = [HUMAN_ROLE, ...ROLES] as const;
export type ShippedRole = (typeof SHIPPED_ROLES)[number];

const ROLE_NAME = /^[a-z][a-z0-9-]*$/;

/** True for a well-formed role name: lowercase letters, digits and -, starting with a letter. */
export function isRoleName(name: string): boolean {
  return ROLE_NAME.test(name);
}

/** True for a role tmb ships: the Human, planner, worker or reviewer. */
export function isShippedRole(role: RoleName): boolean {
  return (SHIPPED_ROLES as readonly string[]).includes(role);
}

/**
 * The role an adapter gives an event from the host's main agent, which is not a subagent. The
 * engine reads the host's role in the record for it: the planner, unless init or a role change named another.
 */
export const MAIN_AGENT = "main-agent";

/**
 * The role an adapter gives an agent starting when the host's input does not say which agent it
 * is. The start goes through, and its recorded decision says tmb could not tell, as a finding.
 */
export const UNNAMED_AGENT = "unnamed-agent";

export const ACTOR_KINDS = ["human", "agent", "tmb"] as const;

/**
 * The parts of tmb that write as tmb: the syncer, for what it learned from the remote; an upgrade of
 * the record; and the lifecycle, for a move tmb makes on its own after another one, such as closing
 * an issue whose work is all merged (trustmybot/tmb#438), and for an amount it computes again when
 * prices arrive (trustmybot/tmb#841).
 */
export const TMB_SOURCES = ["syncer", "upgrade", "lifecycle"] as const;
export type TmbSource = (typeof TMB_SOURCES)[number];

/**
 * An agent's role: one tmb ships, or one the project created. Never the Human's. An agent names the
 * `sessions` row of the host session it acted in when its host gives one; the Human and tmb never do.
 * tmb's syncer also names the remote account that made the change, when the remote says.
 */
export type Actor = { kind: "human" } | { kind: "agent"; role: string; host: string; session?: string } | { kind: "tmb"; source: TmbSource; remote?: string | null };

/** The Human as the caller of a tool or a write. */
export const HUMAN: Actor = { kind: "human" };
/** tmb itself, for what it writes on its own after somebody else's act. */
export const TMB: Actor = { kind: "tmb", source: "lifecycle" };
/** The syncer, as the one who writes an event: a poll, a `remotes` row a sync_state write needs, or what became of a waiting change. */
export const SYNCER = { kind: "tmb", source: "syncer" } as const satisfies Actor;

export class ActorError extends Error {
  override name = "ActorError";
}

/**
 * Refuses an actor that arrives from outside the engine, from a tool call or a hook, when it is
 * missing or malformed. Such an actor is never tmb: only the engine's own code writes as tmb.
 */
export function assertActor(actor: unknown): asserts actor is Actor {
  if (actor !== null && typeof actor === "object" && (actor as Record<string, unknown>).kind === "tmb") {
    throw new ActorError("only tmb's own code writes as tmb");
  }
  assertWriter(actor);
}

/** Refuses a write whose actor is missing or malformed; the store's own check, which lets tmb write. */
export function assertWriter(actor: unknown): asserts actor is Actor {
  if (actor === undefined || actor === null) throw new ActorError("a write needs an actor: the user, or a role and a host");
  if (typeof actor !== "object") throw new ActorError(`actor must be an object, got ${typeof actor}`);
  const { kind, role, host, source, remote, session } = actor as Record<string, unknown>;
  if (!ACTOR_KINDS.includes(kind as (typeof ACTOR_KINDS)[number])) throw new ActorError(`actor kind must be one of ${ACTOR_KINDS.join(", ")}, got ${JSON.stringify(kind)}`);
  if (kind !== "tmb" && source !== undefined && source !== null) throw new ActorError("only tmb carries a source");
  if (remote !== undefined && remote !== null && (kind !== "tmb" || source !== "syncer" || typeof remote !== "string" || remote.trim() === "")) {
    throw new ActorError("only tmb's syncer names a remote account, as a non-empty text");
  }
  if (session !== undefined && session !== null && (kind !== "agent" || typeof session !== "string" || !isId(session))) {
    throw new ActorError("only an agent names a session, by its sessions row's id");
  }
  if (kind === "human") {
    if ((role !== undefined && role !== null) || (host !== undefined && host !== null)) throw new ActorError("the user carries no role or host");
    return;
  }
  if (kind === "tmb") {
    if ((role !== undefined && role !== null) || (host !== undefined && host !== null)) throw new ActorError("tmb carries no role or host");
    if (!TMB_SOURCES.includes(source as TmbSource)) throw new ActorError(`tmb's source must be one of ${TMB_SOURCES.join(", ")}, got ${JSON.stringify(source)}`);
    return;
  }
  if (typeof role !== "string" || !AGENT_ROLE.test(role) || role === "human") {
    throw new ActorError(`agent role must be ${ROLES.join(", ")} or a role the project created, named in lowercase letters, digits and -, got ${JSON.stringify(role)}`);
  }
  if (typeof host !== "string" || host.trim() === "") throw new ActorError("an agent actor needs a host");
}

export type ActorColumns = { actor_kind: string; actor_role: string | null; actor_host: string | null; actor_source: string | null; actor_remote?: string | null; actor_session?: string | null };

export function actorColumns(actor: Actor): ActorColumns {
  if (actor.kind === "human") return { actor_kind: "human", actor_role: null, actor_host: null, actor_source: null };
  if (actor.kind === "tmb") return { actor_kind: "tmb", actor_role: null, actor_host: null, actor_source: actor.source, actor_remote: actor.remote ?? null };
  return { actor_kind: "agent", actor_role: actor.role, actor_host: actor.host, actor_source: null, actor_session: actor.session ?? null };
}

export function actorFromColumns(columns: ActorColumns): Actor {
  if (columns.actor_kind === "human") return { kind: "human" };
  if (columns.actor_kind === "tmb") {
    const remote = columns.actor_remote ?? null;
    return remote === null ? { kind: "tmb", source: columns.actor_source as TmbSource } : { kind: "tmb", source: columns.actor_source as TmbSource, remote };
  }
  const session = columns.actor_session ?? null;
  const agent = { kind: "agent" as const, role: columns.actor_role ?? "", host: columns.actor_host ?? "" };
  return session === null ? agent : { ...agent, session };
}

/** The session's main agent, acting in it. */
export function sessionActor(session: { id: string; host: string; role: string }): Actor {
  return { kind: "agent", role: session.role, host: session.host, session: session.id };
}

/** The `sessions` row an actor acted in; null for the Human, tmb, and an agent whose host gave none. */
export function sessionOfActor(actor: Actor): string | null {
  return actor.kind === "agent" ? (actor.session ?? null) : null;
}
