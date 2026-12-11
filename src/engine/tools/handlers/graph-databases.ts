// The database tools: write, remove and list the project's named SQL databases, and read one
// database's entity-relationship diagram (CODE_GRAPH.md, "A database's entity-relationship diagram").
import {
  type DatabaseDiagram,
  databaseDiagram,
  type DatabaseOverview,
  databaseOverview,
  diagramMermaid,
  getDatabase,
  type NamedDatabase,
  removeDatabase,
  UnknownDatabaseError,
  upsertDatabase,
} from "../../graph/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { FEATURE, type GraphAnswer, graphActor, REPO, TASK_ID, withView } from "./graph-view.ts";

/** Schema pattern: one line of text that is not blank. */
const ONE_LINE = "^[^\\r\\n]*\\S[^\\r\\n]*$";

// --- code_graph_database_set -------------------------------------------------------------------

export const graphDatabaseUpsertSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "The database's name, such as shop; an existing one of that name is replaced.", pattern: NOT_BLANK },
    purpose: { type: "string", description: "What the database holds, in one line.", pattern: ONE_LINE },
    include: {
      type: "array",
      description: "Path patterns of the files where its creating statements are written: a folder (db/shop) or a glob; ** crosses folders, * stays in one.",
      items: { type: "string", pattern: NOT_BLANK },
      minItems: 1,
    },
    exclude: { type: "array", description: "Path patterns to leave out of it; left out, none.", items: { type: "string", pattern: NOT_BLANK } },
    repo: REPO,
  },
  required: ["name", "purpose", "include"],
  additionalProperties: false,
};

/** What the overlap refusal adds: how to fix it and where to see the other database's patterns. */
const OVERLAP_FIX = "narrow the include patterns or add an exclude pattern, then call again; code_graph_database_list shows each database's patterns";

export async function graphDatabaseUpsert(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ database: NamedDatabase }>> {
  const { name, purpose, include, exclude = [], repo } = validateInput<{ name: string; purpose: string; include: string[]; exclude?: string[]; repo?: string }>(
    "code_graph_database_set",
    graphDatabaseUpsertSchema,
    input,
  );
  return withView(store, actor, context, { repo }, (view) => {
    const result = upsertDatabase(view.db, graphActor(actor), { name, purpose, include, exclude });
    // The schema already holds the name, the one-line purpose and the patterns to what upsertDatabase
    // takes, so the refusal left is two databases holding one file.
    if ("reason" in result) throw new HandlerError("refused", `${result.reason}; ${OVERLAP_FIX}`);
    return { database: result.database };
  }, true);
}

// --- code_graph_database_remove ----------------------------------------------------------------

export const graphDatabaseRemoveSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "The database's name or id.", pattern: NOT_BLANK },
    repo: REPO,
  },
  required: ["name"],
  additionalProperties: false,
};

export async function graphDatabaseRemove(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ removed: string }>> {
  const { name, repo } = validateInput<{ name: string; repo?: string }>("code_graph_database_remove", graphDatabaseRemoveSchema, input);
  return withView(store, actor, context, { repo }, (view) => {
    if (getDatabase(view.db, name.trim()) === null) throw new HandlerError("not_found", `no database ${name} in the code graph; code_graph_database_list lists them`);
    const result = removeDatabase(view.db, name);
    if ("reason" in result) throw new HandlerError("refused", result.reason);
    return result;
  }, true);
}

// --- code_graph_database_list ------------------------------------------------------------------

export const graphDatabasesSchema: InputSchema = {
  type: "object",
  properties: { repo: REPO },
  required: [],
  additionalProperties: false,
};

export async function graphDatabases(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<DatabaseOverview>> {
  const { repo } = validateInput<{ repo?: string }>("code_graph_database_list", graphDatabasesSchema, input);
  return withView(store, actor, context, { repo }, (view) => databaseOverview(view.db, view.layer));
}

// --- code_graph_database_diagram ---------------------------------------------------------------

export const graphDatabaseDiagramSchema: InputSchema = {
  type: "object",
  properties: {
    database: {
      type: "string",
      description: "The database's name. Left out, the tables in no named database, which is every table while none is named.",
      pattern: NOT_BLANK,
    },
    task_id: TASK_ID,
    feature: FEATURE,
    repo: REPO,
  },
  required: [],
  additionalProperties: false,
};

/** A diagram as the tool answers it: the database asked for (null for the tables in none), its tables and links, and its Mermaid text. */
export type DiagramAnswer = { database: string | null; diagram: DatabaseDiagram; mermaid: string };

export async function graphDatabaseDiagram(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<DiagramAnswer>> {
  const { database, task_id, feature, repo } = validateInput<{ database?: string; task_id?: string; feature?: string; repo?: string }>(
    "code_graph_database_diagram",
    graphDatabaseDiagramSchema,
    input,
  );
  const name = database?.trim();
  return withView(store, actor, context, { taskId: task_id, feature, repo }, (view) => {
    let diagram: DatabaseDiagram;
    try {
      diagram = databaseDiagram(view.db, view.layer, name);
    } catch (error) {
      if (error instanceof UnknownDatabaseError) throw new HandlerError("not_found", `${error.message}; code_graph_database_list lists them`);
      throw error;
    }
    return { database: name ?? null, diagram, mermaid: diagramMermaid(diagram) };
  });
}
