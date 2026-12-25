// The field names code-graph answered before v0.1.0-dev.44.gh122, each with the name it has now. A machine
// may still hold such a copy, since tmb and code-graph update apart; tmb reads the new names alone, so the
// former ones end here. A direct read of the graph's database keeps the stored column's name, files.lane.
import type * as CodeGraph from "@trustmybot/code-graph";

const NEW_NAMES: Readonly<Record<string, string>> = {
  lane: "codeType",
  placements: "symbols",
  mayCallers: "possibleCallers",
  mayCallees: "possibleCallees",
};

function withNewNames<T>(answer: T): T {
  if (Array.isArray(answer)) return answer.map(withNewNames) as T;
  if (answer === null || typeof answer !== "object") return answer;
  return Object.fromEntries(Object.entries(answer).map(([name, value]) => [Object.hasOwn(NEW_NAMES, name) ? NEW_NAMES[name]! : name, withNewNames(value)])) as T;
}

type Upsert = typeof CodeGraph.upsertArea;
type AreaInput = Omit<Parameters<Upsert>[2], "placements">;

/** code-graph's reads whose answers hold a renamed field, and its area write, in the new names whichever copy `codeGraph` gives. */
export function readsInNewNames(codeGraph: () => typeof CodeGraph) {
  const renamed = <Given extends unknown[], Answer>(read: (cg: typeof CodeGraph) => (...given: Given) => Answer) => (...given: Given): Answer => withNewNames(read(codeGraph())(...given));
  return {
    find: renamed((cg) => cg.find),
    listAreas: renamed((cg) => cg.listAreas),
    lookupSymbol: renamed((cg) => cg.lookupSymbol),
    projectMap: renamed((cg) => cg.projectMap),
    scope: renamed((cg) => cg.scope),
    symbolCard: renamed((cg) => cg.symbolCard),
    upsertArea(db: Parameters<Upsert>[0], actor: Parameters<Upsert>[1], { symbols, ...area }: AreaInput, commit: string): ReturnType<Upsert> {
      // Every copy takes the former input name; one released before the rename knows no other.
      const cg = codeGraph();
      const result = cg.upsertArea(db, actor, { ...area, placements: symbols }, commit);
      return "reason" in result ? { reason: result.reason.replace(/^these placements name no symbol of /, "these symbols are not in ") } : withNewNames(result);
    },
  };
}
