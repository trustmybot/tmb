import { type RoleModelPair, SESSION_MODEL } from "./setting-types.ts";

export const ROLE_MODEL_FAMILY_PATTERN = "^(?!session$)[a-z][a-z0-9]*(?:-(?!v[0-9]+(?:-|$))[a-z][a-z0-9]*)*$";
const roleModelFamily = new RegExp(ROLE_MODEL_FAMILY_PATTERN);

export function isRoleModelFamily(model: string): boolean {
  return roleModelFamily.test(model);
}

export function sameRoleModelPair(a: RoleModelPair, b: RoleModelPair): boolean {
  return a.model === b.model && a.effort === b.effort;
}
