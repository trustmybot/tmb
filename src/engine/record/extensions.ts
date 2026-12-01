// What a project adds to its team (trustmybot/tmb#468): one row per created agent, project skill,
// tool server or host plugin, found by its kind, name and source. An install lands as `installed`, or
// as `broken` when its wiring failed, which the next session start reports; an uninstall keeps the row
// as `removed`, because the runs of a created agent still name it. The install, wiring and uninstall
// pipelines that call this are elsewhere: this is the record of their outcome.
import { type Actor, isShippedRole } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import { EXTENSION_KINDS, EXTENSION_STATES, type ExtensionKind, type ExtensionState, ValueError, assertOneOf } from "./values.ts";

/** An install to record: what it is, where it was published (null when written in the project), what was wired, and whether the wiring failed. */
export type NewExtensionInstall = {
  kind: ExtensionKind;
  name: string;
  source: string | null;
  /** Each role it is attached to and what was wired, so an uninstall reverses exactly that. */
  attachments?: unknown[];
  /** True when the install landed but its wiring failed: the row is `broken`. */
  broken?: boolean;
};

export type Extension = {
  id: string;
  kind: ExtensionKind;
  name: string;
  /** Where it was published, with its version; null when it was written in the project. */
  source: string | null;
  state: ExtensionState;
  attachments: unknown[];
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};

export type ExtensionFilter = { kind?: ExtensionKind; state?: ExtensionState };

type ExtensionRow = {
  id: string;
  kind: ExtensionKind;
  name: string;
  source: string | null;
  state: ExtensionState;
  attachments: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function toExtension(row: ExtensionRow): Extension {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    source: row.source,
    state: row.state,
    attachments: JSON.parse(row.attachments) as unknown[],
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function nameOf(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new ValueError(`an extension's name must be a non-blank text, got ${JSON.stringify(value)}`);
  return value;
}

function sourceOf(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.trim() === "") throw new ValueError(`an extension's source must be a non-blank text, or null for one written in the project, got ${JSON.stringify(value)}`);
  return value;
}

/** True for a value JSON keeps as it is: a text, a finite number, a boolean, null, or a list or plain object of these. */
function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) return Object.values(value).every(isJsonValue);
  return false;
}

/** Refuses attachments that are not a JSON array, such as an object, a text, or a list holding a value JSON cannot keep. */
function attachmentsOf(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !isJsonValue(value)) throw new ValueError(`an extension's attachments must be a JSON array, got ${JSON.stringify(value) ?? String(value)}`);
  return value;
}

export class ExtensionRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Records an install as `installed`, or `broken` when its wiring failed, and returns its row. One
   * (kind, name, source) has one row: a second install of an installed one returns it and writes
   * nothing, and one of a broken or removed one sets its state and attachments again.
   */
  recordExtensionInstall(install: NewExtensionInstall, actor: Actor): Extension {
    assertOneOf("an extension's kind", EXTENSION_KINDS, install.kind);
    const name = nameOf(install.name);
    const source = sourceOf(install.source);
    const attachments = attachmentsOf(install.attachments);
    const state: ExtensionState = install.broken === true ? "broken" : "installed";
    return this.log.transaction(() => {
      const held = this.findExtension(install.kind, name, source);
      if (held === null) {
        const id = this.log.create(actor, "extension", { kind: install.kind, name, source, state, attachments });
        return this.getExtension(id) as Extension;
      }
      if (held.state === "installed") return held;
      this.log.update(actor, "extension", held.id, { state, attachments });
      return this.getExtension(held.id) as Extension;
    });
  }

  /** Marks an extension the record holds `broken`; `detail`, when given, is kept in the event only. A broken one stays as it is. */
  markExtensionBroken(id: string, detail: string | null | undefined, actor: Actor): void {
    if (detail !== undefined && detail !== null && typeof detail !== "string") throw new ValueError(`a broken extension's detail must be a text, got ${JSON.stringify(detail)}`);
    this.setState(id, "broken", actor, detail === undefined || detail === null ? {} : { detail });
  }

  /** Marks an extension the record holds `removed` and keeps its row, which its runs still name. A removed one stays as it is. */
  markExtensionRemoved(id: string, actor: Actor): void {
    this.setState(id, "removed", actor, {});
  }

  /**
   * Replaces the attachments of an extension the record holds, such as a skill's roles when it is
   * installed again with others. The same attachments write nothing.
   */
  setExtensionAttachments(id: string, attachments: unknown[], actor: Actor): void {
    const replaced = attachmentsOf(attachments);
    this.log.transaction(() => {
      const held = this.getExtension(id);
      if (held === null) throw new ValueError(`no extension ${id} in the record`);
      if (JSON.stringify(held.attachments) === JSON.stringify(replaced)) return;
      this.log.update(actor, "extension", id, { attachments: replaced });
    });
  }

  getExtension(id: string): Extension | null {
    const row = this.log.db.query("SELECT * FROM extensions WHERE id = ?").get(id) as ExtensionRow | null;
    return row === null ? null : toExtension(row);
  }

  /** The row of one (kind, name, source), a null source being one written in the project; null when there is none. */
  findExtension(kind: ExtensionKind, name: string, source: string | null): Extension | null {
    const row = this.log.db.query("SELECT * FROM extensions WHERE kind = ? AND name = ? AND COALESCE(source, '') = COALESCE(?, '')").get(kind, name, source) as ExtensionRow | null;
    return row === null ? null : toExtension(row);
  }

  /** The extensions of a kind, a state or both, oldest first; every one when no filter is given. */
  listExtensions(filter: ExtensionFilter = {}): Extension[] {
    if (filter.kind !== undefined) assertOneOf("an extension's kind", EXTENSION_KINDS, filter.kind);
    if (filter.state !== undefined) assertOneOf("an extension's state", EXTENSION_STATES, filter.state);
    const rows = this.log.db
      .query("SELECT * FROM extensions WHERE (?1 IS NULL OR kind = ?1) AND (?2 IS NULL OR state = ?2) ORDER BY id")
      .all(filter.kind ?? null, filter.state ?? null) as ExtensionRow[];
    return rows.map(toExtension);
  }

  private setState(id: string, state: ExtensionState, actor: Actor, detail: Record<string, unknown>): void {
    this.log.transaction(() => {
      const held = this.getExtension(id);
      if (held === null) throw new ValueError(`no extension ${id} in the record`);
      if (held.state === state) return;
      this.log.update(actor, "extension", id, { ...detail, state });
    });
  }
}

/** The installed agent extension a run's runner names, by its name; null for a shipped role or a name no installed agent has. */
export function installedAgentOf(log: EventLog, runner: string | null | undefined): string | null {
  if (runner === undefined || runner === null || isShippedRole(runner)) return null;
  const row = log.db.query("SELECT id FROM extensions WHERE kind = 'agent' AND state = 'installed' AND name = ? ORDER BY id LIMIT 1").get(runner) as { id: string } | null;
  return row?.id ?? null;
}

/**
 * True when `role` is a consultant: its agent row, still in force, carries the mark tmb wrote at
 * team_role_create (`attachments: [{role, consultant: true}]`). Only that row counts, never a
 * prompt's text; a shipped role, or one whose agent row is removed or missing, is no consultant.
 */
export function isConsultant(extensions: Pick<ExtensionRepository, "findExtension">, role: string): boolean {
  if (isShippedRole(role)) return false;
  const agent = extensions.findExtension("agent", role, null);
  if (agent === null || agent.state === "removed") return false;
  return agent.attachments.some((entry) => typeof entry === "object" && entry !== null && (entry as { role?: unknown }).role === role && (entry as { consultant?: unknown }).consultant === true);
}
