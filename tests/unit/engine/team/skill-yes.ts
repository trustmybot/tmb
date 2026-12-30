// Installs and removes a skill as the user's yes does: from the reading it was shown, made just before.
import { installSkill as install, readSkillInstall, readSkillRemoval, removeSkill as remove, type ProjectSkillHost } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";

export const installSkill = (store: Store, hosts: readonly ProjectSkillHost[], project: string, name: string, roles: readonly string[], actor: Actor) =>
  install(store, hosts, project, name, roles, readSkillInstall(store, hosts, project, name, roles), actor);

export const removeSkill = (store: Store, hosts: readonly ProjectSkillHost[], project: string, name: string, actor: Actor) =>
  remove(store, hosts, project, name, readSkillRemoval(store, hosts, project, name), actor);
