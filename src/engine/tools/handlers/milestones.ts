// Local milestones: make one, change its title, description and due date, close it and reopen it, beside the
// issue operations the dashboard calls. A milestone mirrored from a remote changes there and comes
// in with the sync. They are no agent tool, so they are not in the operation table.
import { type Actor, type Milestone, type MilestoneChanges, isDay, MILESTONE_STATES, type MilestoneState, type Store, ValueError } from "../../record/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, RECORD_ID, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";

/** The milestone after the call, and the fields the call changed. */
export type MilestoneChange = { milestone: Milestone; changed: (keyof MilestoneChanges)[] };

const TITLE = { type: "string", description: "Its title, which no other milestone of its repo has.", pattern: NOT_BLANK } as const;
const ID = { type: "string", description: "The milestone's id.", pattern: RECORD_ID } as const;

const createSchema: InputSchema = {
  type: "object",
  properties: {
    title: TITLE,
    description: { type: "string", description: "What it is for." },
    due_on: { type: "string", description: "The day it is due, as YYYY-MM-DD; \"\" is none." },
    repo: { type: "string", description: "The repo's name in the workspace; needed when it has several.", pattern: NOT_BLANK },
  },
  required: ["title"],
  additionalProperties: false,
};

const editSchema: InputSchema = {
  type: "object",
  properties: {
    id: ID,
    title: TITLE,
    description: { type: "string", description: "What it is for; \"\" clears it." },
    due_on: { type: "string", description: "The day it is due, as YYYY-MM-DD; \"\" clears it." },
  },
  required: ["id"],
  additionalProperties: false,
};

const stateSchema: InputSchema = {
  type: "object",
  properties: { id: ID, state: { type: "string", description: "Open or closed.", enum: MILESTONE_STATES } },
  required: ["id", "state"],
  additionalProperties: false,
};

/** The due date to write: undefined when none was sent, null for "". A past day is taken, as on GitHub. */
function dueOnOf(sent: string | undefined): string | null | undefined {
  if (sent === undefined) return undefined;
  if (sent === "") return null;
  if (!isDay(sent)) throw new HandlerError("invalid_input", `due_on must be a calendar day as YYYY-MM-DD, such as 2027-01-18, or "" for none, got ${JSON.stringify(sent)}`);
  return sent;
}

function asRefusal<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (error instanceof ValueError) throw new HandlerError("refused", error.message);
    throw error;
  }
}

/** The change to a local milestone; one mirrored from a remote is refused, whatever the change, and one gone from its remote is not found. */
function changeLocal(store: Store, actor: Actor, id: string, changes: MilestoneChanges): MilestoneChange {
  return asRefusal(() =>
    store.transaction(() => {
      if (store.milestones.getMilestone(id) === null) throw new HandlerError("not_found", `no milestone ${id} in the record`);
      const row = store.mirror.rowOf("milestone", id)!;
      if (row.remote_id !== null) {
        throw new HandlerError("refused", `milestone ${id} is mirrored from ${String(row.remote)} and was not changed: change it there, and the change comes into the record with the next sync. The record is unchanged.`);
      }
      const changed = store.milestones.updateMilestone(actor, id, changes);
      return { milestone: store.milestones.getMilestone(id)!, changed };
    }),
  );
}

/** Makes an open local milestone in the repo named, or the project's only one. */
export function createMilestone(store: Store, actor: Actor, input: unknown, context: OperationContext): Milestone {
  const { title, description, due_on, repo } = validateInput<{ title: string; description?: string; due_on?: string; repo?: string }>("a new milestone", createSchema, input);
  const dueOn = dueOnOf(due_on);
  const { name } = resolveRepo(store, context.projectDir, repo);
  return asRefusal(() =>
    store.transaction(() => {
      const id = store.milestones.createMilestone(actor, { title, description, dueOn, repoId: store.registerRepo(actor, name) });
      return store.milestones.getMilestone(id)!;
    }),
  );
}

/** Changes a local milestone's title, description, due date or several of them; what it holds already writes no event. */
export function editMilestone(store: Store, actor: Actor, input: unknown): MilestoneChange {
  const { id, title, description, due_on } = validateInput<{ id: string; title?: string; description?: string; due_on?: string }>("a milestone's edit", editSchema, input);
  if (title === undefined && description === undefined && due_on === undefined) throw new HandlerError("invalid_input", "a milestone's edit needs at least one of title, description, due_on");
  return changeLocal(store, actor, id, { title, description, dueOn: dueOnOf(due_on) });
}

/** Closes or reopens a local milestone, leaving its issues as they are; the state it has writes no event. */
export function setMilestoneState(store: Store, actor: Actor, input: unknown): MilestoneChange {
  const { id, state } = validateInput<{ id: string; state: MilestoneState }>("a milestone's state change", stateSchema, input);
  return changeLocal(store, actor, id, { state });
}
