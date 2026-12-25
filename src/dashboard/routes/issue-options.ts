// What the page's New issue form and issue sidebar offer for one repo: its issue forms, as the
// engine's issue_form_list reads them, its milestones, the project's types, the assignees its issues
// use with the chosen accounts, and the labels issue_create takes there.
import { existsSync } from "node:fs";
import { type Actor, AREA_GROUP, graphDbPath, HandlerError, labelsInForce, listAreas, listsInForce, openGraphDbReadOnly, type OperationContext, OPERATIONS, readSettings, resolveRepo, type Store, triageMarks } from "../../engine/index.ts";
import type { RecordQueries } from "../record/index.ts";
import { chosenAccounts, withAccounts } from "./identity.ts";

/** The area every repo has, with or without a code graph. */
const TESTS_AREA = "tests";

type LabelGroupOptions = { name: string; at_most: number | null; labels: { name: string; description: string }[] };

/** The options for the repo `named` names, or the only one; a workspace of several with none named is refused, as issue_create is. `namedAccount` is the account the page chose, a login or every account, when it chose one. */
export function issueOptions(store: Store, actor: Actor, context: OperationContext, queries: RecordQueries, named: string | undefined, namedAccount: string | null) {
  const repo = resolveRepo(store, context.projectDir, named).name;
  const { account } = readSettings(store);
  const { milestones, types: typesInUse, assignees } = queries.issueChoices(named);
  // With no list of types the engine takes any, so those in use are the only ones to offer.
  const { types } = listsInForce(store, readSettings(store), repo);
  const groups = labelGroups(store, context.projectDir, repo);
  // The engine puts the mark on itself, the project's own label where one is mapped to it.
  const marks = new Set(triageMarks(labelsInForce(store, readSettings(store), repo).list));
  return {
    ...issueForms(store, actor, context, named),
    milestones,
    types: types === null ? typesInUse : Object.keys(types),
    assignees: withAccounts(assignees, chosenAccounts(account, namedAccount)),
    label_groups: groups.map((group) => ({ ...group, labels: group.labels.filter((label) => !marks.has(label.name)) })),
    triage_group: groups.find((group) => group.labels.some((label) => marks.has(label.name)))?.name ?? null,
  };
}

/** The repo's issue forms, or none with the reason they cannot be read, such as no base branch: an issue needs no form. */
function issueForms(store: Store, actor: Actor, context: OperationContext, named: string | undefined): { forms: unknown[]; forms_problem: string | null } {
  try {
    const { forms } = OPERATIONS.issue_form_list.run(store, actor, named === undefined ? {} : { repo: named }, context) as { forms: unknown[] };
    return { forms, forms_problem: null };
  } catch (error) {
    if (error instanceof HandlerError) return { forms: [], forms_problem: error.message };
    throw error;
  }
}

/** The repo's label groups in force, its own list's or the project's; while its list names no area, the areas are the code graph's, as issue_create reads them. */
function labelGroups(store: Store, projectDir: string, repo: string | null): LabelGroupOptions[] {
  const { groups, other = {} } = labelsInForce(store, readSettings(store), repo).list;
  // The labels with no group are offered too, under no name: no group's name is empty.
  const ungrouped: LabelGroupOptions[] = Object.keys(other).length === 0 ? [] : [{ name: "", at_most: null, labels: Object.entries(other).map(([name, description]) => ({ name, description })) }];
  const listed = Object.entries(groups).map(([name, group]) => ({
    name,
    at_most: group.at_most ?? null,
    labels: Object.entries(group.labels).map(([label, description]) => ({ name: label, description })),
  }));
  const own = listed.find((group) => group.name === AREA_GROUP);
  if (own !== undefined && own.labels.length > 0) return [...listed, ...ungrouped];
  const labels = graphAreas(projectDir, repo).map(({ name, purpose }) => ({ name: areaLabel(name), description: purpose }));
  return [...listed.filter((group) => group !== own), { name: AREA_GROUP, at_most: own?.at_most ?? null, labels }, ...ungrouped];
}

/** The label of a code graph area. */
export const areaLabel = (area: string) => `${AREA_GROUP}/${area}`;

/** The areas of the repo's code graph as last indexed: reading them never starts a rebuild. */
export function graphAreas(projectDir: string, repo: string | null): { name: string; purpose: string }[] {
  const areas = readAreas(projectDir, repo);
  return areas.some((area) => area.name === TESTS_AREA) ? areas : [{ name: TESTS_AREA, purpose: "Test code." }, ...areas];
}

function readAreas(projectDir: string, repo: string | null): { name: string; purpose: string }[] {
  if (!existsSync(graphDbPath(projectDir, repo))) return [];
  try {
    const db = openGraphDbReadOnly(projectDir, repo);
    try {
      return listAreas(db).map(({ name, purpose }) => ({ name, purpose }));
    } finally {
      db.close();
    }
  } catch {
    // A graph that cannot be read offers no areas; the form still works without them.
    return [];
  }
}
