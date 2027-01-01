import type { Actor, Store } from "../../record/index.ts";
import { searchSkills } from "../../team/index.ts";
import { type InputSchema, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";

export const skillSearchSchema: InputSchema = {
  type: "object",
  properties: {
    query: { type: "string", pattern: "^(?=[\\s\\S]{1,256}$)[\\s\\S]*\\S", description: "An exact skill name or words describing the work, at most 256 characters." },
    limit: { type: "integer", minimum: 1, maximum: 10, description: "The most matches to return, 5 by default." },
  },
  required: ["query"],
  additionalProperties: false,
};

export function skillSearch(store: Store, actor: Actor, input: unknown, context: OperationContext) {
  const { query, limit = 5 } = validateInput<{ query: string; limit?: number }>("skill_search", skillSearchSchema, input);
  return { matches: actor.kind === "agent" ? searchSkills(store, context.projectDir, actor.host, actor.role, query, limit) : [] };
}
