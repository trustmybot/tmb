// The design docs (trustmybot/tmb#302): one `doc` tool adds, updates, retires and lists the record's
// rows saying where each design lives and what it is for. Writes are the planner's and the Human's;
// every role may list. The record holds the rules; this file checks the input and names each refusal.
import type { Permission } from "../../gates/index.ts";
import { type Actor, type Doc, type DocChanges, type Store, ValueError } from "../../record/index.ts";
import { resolveRepo, workingRepos, workspaceRepos } from "../../workspace/index.ts";
import type { OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, RECORD_ID, validateInput } from "../input.ts";

export const DOC_ACTIONS = ["add", "update", "retire", "list"] as const;
type DocAction = (typeof DOC_ACTIONS)[number];

export const DOC_LIST_STATES = ["current", "retired", "all"] as const;
type DocListState = (typeof DOC_LIST_STATES)[number];

/** The permission a write of a doc needs; listing is reading the record. */
const MANAGE: Permission = "doc.manage";
const READ: Permission = "record.read";
export const DOC_POSSIBLE_PERMISSIONS: readonly Permission[] = [MANAGE, READ];

export const docSchema: InputSchema = {
  type: "object",
  properties: {
    action: { type: "string", description: "What to do.", enum: DOC_ACTIONS },
    id: { type: "string", description: "The doc, for update and retire.", pattern: RECORD_ID },
    location: { type: "string", description: "A repo path, a link, or a name for a body kept here.", pattern: NOT_BLANK },
    title: { type: "string", description: "Its title.", pattern: NOT_BLANK },
    purpose: { type: "string", description: "What it is for and when to read it.", pattern: NOT_BLANK },
    body: { type: "string", description: "Its text, when the record keeps it.", pattern: NOT_BLANK },
    repo: { type: "string", description: "The repo, in a workspace.", pattern: NOT_BLANK },
    state: { type: "string", description: "For list; current by default.", enum: DOC_LIST_STATES },
  },
  required: ["action"],
  additionalProperties: false,
};

type DocInput = { action: DocAction; id?: string; location?: string; title?: string; purpose?: string; body?: string; repo?: string; state?: DocListState };

/** The fields each action takes besides `action`. */
const FIELDS: Readonly<Record<DocAction, readonly (keyof DocInput)[]>> = {
  add: ["location", "title", "purpose", "body", "repo"],
  update: ["id", "location", "title", "purpose", "body"],
  retire: ["id"],
  list: ["repo", "state"],
};

/** The permissions a call needs, read from its input: list reads the record, every other action writes a doc. */
export function docPermissions(input: unknown): readonly Permission[] {
  const action = typeof input === "object" && input !== null ? (input as Record<string, unknown>).action : undefined;
  return [action === "list" ? READ : MANAGE];
}

/** What the tool answers: the doc a write leaves, or the docs a list finds. */
export type DocResult = Doc | Doc[];

export function doc(store: Store, actor: Actor, input: unknown, context: OperationContext): DocResult {
  const request = validateInput<DocInput>("doc", docSchema, input);
  const taken = FIELDS[request.action];
  const extra = Object.keys(request).filter((key) => key !== "action" && !taken.includes(key as keyof DocInput));
  if (extra.length > 0) throw new HandlerError("invalid_input", `doc ${request.action} does not take ${extra.join(", ")}; it takes ${taken.join(", ")}`);
  switch (request.action) {
    case "add":
      return add(store, actor, request, context);
    case "update":
      return update(store, actor, request);
    case "retire":
      return retire(store, actor, request);
    case "list":
      return list(store, actor, request, context);
  }
}

function add(store: Store, actor: Actor, request: DocInput, context: OperationContext): Doc {
  const missing = (["location", "title", "purpose"] as const).filter((field) => request[field] === undefined);
  if (missing.length > 0) throw new HandlerError("invalid_input", `doc add needs ${missing.join(", ")}`);
  const repoId = store.registerRepo(actor, resolveRepo(store, context.projectDir, request.repo).name);
  const id = refusingValueErrors(() =>
    store.addDoc(actor, { repoId, location: request.location!, title: request.title!, purpose: request.purpose!, body: request.body ?? null }),
  );
  return store.getDoc(id)!;
}

function update(store: Store, actor: Actor, request: DocInput): Doc {
  const id = requireId(request);
  const changes: DocChanges = {};
  for (const field of ["location", "title", "purpose", "body"] as const) if (request[field] !== undefined) changes[field] = request[field];
  if (Object.keys(changes).length === 0) throw new HandlerError("invalid_input", "doc update needs at least one of location, title, purpose, body to change");
  requireDoc(store, id);
  refusingValueErrors(() => store.updateDoc(actor, id, changes));
  return store.getDoc(id)!;
}

function retire(store: Store, actor: Actor, request: DocInput): Doc {
  const id = requireId(request);
  if (requireDoc(store, id).state === "retired") throw new HandlerError("refused", `doc ${id} is retired already; doc list with state retired lists it`);
  store.retireDoc(actor, id);
  return store.getDoc(id)!;
}

function list(store: Store, actor: Actor, request: DocInput, context: OperationContext): Doc[] {
  const state = request.state ?? "current";
  const repos = workspaceRepos(store);
  // Without a repo named, a workspace lists every repo tmb works in; a single-repo project its one repo.
  const names = request.repo !== undefined || repos === null ? [resolveRepo(store, context.projectDir, request.repo).name] : workingRepos(repos);
  const docs = names.flatMap((name) => store.listDocs(store.registerRepo(actor, name), { retired: state !== "current" }));
  return state === "retired" ? docs.filter((each) => each.state === "retired") : docs;
}

function requireId(request: DocInput): string {
  if (request.id === undefined) throw new HandlerError("invalid_input", `doc ${request.action} needs id; doc list lists the docs`);
  return request.id;
}

function requireDoc(store: Store, id: string): Doc {
  const held = store.getDoc(id);
  if (held === null) throw new HandlerError("not_found", `no doc ${id} in the record; doc list lists the docs`);
  return held;
}

/** The record's refusal of a doc, such as a location another doc of the repo holds, as an answer the caller can act on. */
function refusingValueErrors<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (error instanceof ValueError) throw new HandlerError("refused", error.message);
    throw error;
  }
}
