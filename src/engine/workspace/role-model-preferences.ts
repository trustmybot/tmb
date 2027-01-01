// What a role's preference says: the family words of models, and the range of models and efforts a role may run on.
import { hasKeyShape } from "../platform/index.ts";
import { modelNameOf, variantEffortOf } from "./host-models.ts";
import { type RoleModelPair, type RoleModelRange, SESSION_MODEL } from "./setting-types.ts";

export const ROLE_MODEL_FAMILY_PATTERN = "^(?!session$)[a-z][a-z0-9]*(?:-(?!v[0-9]+(?:-|$))[a-z][a-z0-9]*)*$";
const roleModelFamily = new RegExp(ROLE_MODEL_FAMILY_PATTERN);

export function isRoleModelFamily(model: string): boolean {
  return roleModelFamily.test(model);
}

export function sameRoleModelPair(a: RoleModelPair, b: RoleModelPair): boolean {
  return a.model === b.model && a.effort === b.effort;
}

const familyReaders = new Set<(model: string) => string | undefined>();

/** Registers how an adapter recognizes family keywords in its provider's model IDs, each given as modelNameOf reads its name. */
export function registerRoleModelFamily(read: (model: string) => string | undefined): void {
  familyReaders.add(read);
}

/** The family an adapter's provider names its model IDs by, and whether the name says more than that family's version, such as a context size; undefined for a name of a form no adapter knows. */
export function readFamily(model: string): { family: string; qualified: boolean } | undefined {
  if (hasKeyShape(model)) return undefined;
  const { name, context } = modelNameOf(model);
  const [id, ...suffixes] = name.split(":") as [string, ...string[]];
  for (const read of familyReaders) {
    const family = read(id);
    // A number after a colon is a version, as in `-v1:0`; anything else, such as `:free`, picks a variant.
    if (family !== undefined && isRoleModelFamily(family)) return { family, qualified: context !== "" || suffixes.some((suffix) => !/^\d+$/u.test(suffix)) };
  }
  return undefined;
}

export function knownFamilyOf(model: string): string | undefined {
  return readFamily(model)?.family;
}

/** The unversioned family keyword for a hosted model: its known family, or the name itself when it has a keyword's form. */
export function roleModelFamilyOf(model: string): string | undefined {
  const { name } = modelNameOf(model);
  return knownFamilyOf(model) ?? (isRoleModelFamily(name) && !hasKeyShape(model) ? name : undefined);
}

/** Every effort word the hosts take, from the least to the most. */
export const EFFORT_ORDER: readonly string[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

const familyOrders: (readonly string[])[] = [];

/** Registers the families of an adapter's vendor, from the least to the most capable. Any host may run them, so the order is found by family. */
export function registerFamilyOrder(families: readonly string[]): void {
  familyOrders.push(families);
}

/** The order that holds `family`, or undefined while no adapter registered one. */
export function familyOrderOf(family: string): readonly string[] | undefined {
  return familyOrders.find((order) => order.includes(family));
}

/** Every family a range can name, in order within each vendor. */
export function orderedFamilies(): readonly string[] {
  return [...new Set(familyOrders.flat())];
}

/** The families strictly between the ends of `range`, in order. */
export function familiesBetween([minimum, maximum]: RoleModelRange): readonly string[] {
  const order = familyOrderOf(minimum.model) ?? [];
  return order.slice(order.indexOf(minimum.model) + 1, order.indexOf(maximum.model));
}

/** `pair` with the effort its model's ID carries on `host`, when it names none itself. */
export function withOwnEffort(host: string, { model, effort = variantEffortOf(host, model) }: RoleModelPair): RoleModelPair {
  return effort === undefined ? { model } : { model, effort };
}

/** The efforts that bound `model` in `range`: an end's effort holds for the end's own model alone. */
function effortBounds([minimum, maximum]: RoleModelRange, model: string): { least?: string; most?: string } {
  const family = roleModelFamilyOf(model);
  return { least: family === minimum.model ? minimum.effort : undefined, most: family === maximum.model ? maximum.effort : undefined };
}

/** `effort`, moved to the nearest one `range` allows `model`; without an effort, or with an unknown one, the end's own where an end has one. */
export function effortInRange(range: RoleModelRange, model: string, effort: string | undefined): string | undefined {
  const { least, most } = effortBounds(range, model);
  const level = effort === undefined ? -1 : EFFORT_ORDER.indexOf(effort);
  if (level === -1) return least ?? most ?? effort;
  if (least !== undefined && level < EFFORT_ORDER.indexOf(least)) return least;
  return most !== undefined && level > EFFORT_ORDER.indexOf(most) ? most : effort;
}

/** Whether `range` allows `pair` as named. At an end that has an effort, a pair without one is outside, as the host would pick it. */
export function inRange(range: RoleModelRange, { model, effort }: RoleModelPair): boolean {
  const family = roleModelFamilyOf(model);
  const isListed = family === range[0].model || family === range[1].model || (family !== undefined && familiesBetween(range).includes(family));
  return isListed && effortInRange(range, model, effort) === effort;
}

/** Why `range` cannot tell whether it allows `model`, whose family no order holds; undefined when one does, or for the session's word, which is no model. */
export function unknownFamilyRefusal([minimum]: RoleModelRange, model: string): string | undefined {
  const family = roleModelFamilyOf(model);
  if (model === SESSION_MODEL || (family !== undefined && familyOrderOf(family) !== undefined)) return undefined;
  return `tmb does not know where the model "${model}" stands in the order ${familyOrderOf(minimum.model)?.join(", ")}; name one of these families, or update tmb`;
}

/** The two ends of a range as one text, such as `<family>:<effort> to <family>`. */
export function rangeText(range: RoleModelRange): string {
  return range.map(({ model, effort }) => (effort === undefined ? model : `${model}:${effort}`)).join(" to ");
}
