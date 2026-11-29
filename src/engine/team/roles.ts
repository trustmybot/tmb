// The subagent roles, written once in host-neutral form; each host adapter writes them in
// its host's own format.
import { namingProgram } from "../platform/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { readSettings, type RoleModels } from "../workspace/index.ts";
import type { ProjectRole, Store } from "../record/index.ts";
import { REVIEWER_FILE, WORKER_FILE, withRules } from "./prompt-files.ts";

/** What a role may do, in host-neutral terms; each adapter maps these onto its host's tools. Every role also gets tmb's own tools. */
export const CAPABILITIES = ["read-files", "edit-files", "run-commands"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type SubagentRole = {
  /** The role's name, which is also its file name: lowercase letters, digits and hyphens. */
  name: string;
  /** When the host should start this role, in one line. */
  description: string;
  /** The role's prompt, ending with the rules every role gets, naming the running program in its commands. */
  prompt: string;
  capabilities: readonly Capability[];
  /** The host starts the role in a worktree of its own, which tmb adopts as the task's. */
  ownWorktree?: boolean;
  /** The model the host runs the role on, as the project set it; absent, the session's. */
  model?: string;
  /** The effort, as the project set it; absent, the host's own choice. */
  effort?: string;
};

/** The planner is the host's main agent, not a subagent, so it is not listed here. */
export const SUBAGENT_ROLES: readonly SubagentRole[] = [
  {
    name: WORKER_FILE.name,
    description: WORKER_FILE.description!,
    // Read when the role is written and when its written file is compared, so both name the running program.
    get prompt() {
      return namingProgram(withRules(WORKER_FILE.body));
    },
    capabilities: ["read-files", "edit-files", "run-commands"],
    ownWorktree: true,
  },
  {
    name: REVIEWER_FILE.name,
    description: REVIEWER_FILE.description!,
    get prompt() {
      return namingProgram(withRules(REVIEWER_FILE.body));
    },
    capabilities: ["read-files", "run-commands"],
  },
];

/**
 * A role the project created, as its agent file is written: the prompt the planner wrote, then the
 * one line every tmb role carries, so its tool calls name it, then the rules every role gets. It keeps every host tool: a role file
 * takes away only what the role must never use.
 */
export function createdSubagentRole(role: ProjectRole): SubagentRole {
  return {
    name: role.name,
    description: role.purpose,
    prompt: withRules(`${role.prompt.trimEnd()}\n\nPass \`role: "${role.name}"\` on every call to tmb's tools.\n`),
    capabilities: CAPABILITIES,
  };
}

/** Each role with the model and effort `models` sets for it, and a role `models` leaves out with neither. */
export function withRoleModels(roles: readonly SubagentRole[], models: RoleModels | null): SubagentRole[] {
  return roles.map((role) => {
    const { model: _model, effort: _effort, ...rest } = role;
    // Spread reads each getter once, so the prompt names the program running now.
    const own = { ...rest, prompt: role.prompt };
    const pair = models?.[role.name];
    if (pair === undefined) return own;
    return { ...own, model: pair.model, ...(pair.effort === undefined ? {} : { effort: pair.effort }) };
  });
}

/** Every subagent role in a project, each on the model the project set for it: the ones tmb ships, then the ones the project created. */
export function subagentRolesOf(store: Store): SubagentRole[] {
  return withRoleModels([...SUBAGENT_ROLES, ...store.listRoles().map(createdSubagentRole)], readSettings(store).role_models);
}

/**
 * The project's subagent roles, read from its record; only the ones tmb ships before it has one.
 * Throws when the record cannot be read, so no created role's file is taken for one tmb no longer has.
 */
export function projectSubagentRoles(projectDir: string): SubagentRole[] {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    if (opened.error.failure === "missing") return [...SUBAGENT_ROLES];
    throw new Error(`tmb cannot read the record for its roles: ${opened.error.message}`);
  }
  try {
    return subagentRolesOf(opened.store);
  } finally {
    opened.store.close();
  }
}
