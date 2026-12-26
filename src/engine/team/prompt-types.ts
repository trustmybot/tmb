// The types of a parsed prompt: what a role's, a skill's and a rule's folder hold once parsed, and the
// capabilities a role may have. They describe what prompt-files.ts reads and prompt-headers.ts parses.

/** What a role may do, in host-neutral terms; each adapter maps these onto its host's tools. Every role also gets tmb's own tools. */
export const CAPABILITIES = ["read-files", "edit-files", "run-commands"] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** The roles a rule's header may name: tmb's own. */
export const RULE_ROLES = ["planner", "worker", "reviewer", "curator"] as const;
export type RuleRole = (typeof RULE_ROLES)[number];

/** A role's or a skill's file: the header's name and description, and the body after the header. */
export type PromptFile = { readonly name: string; readonly description?: string; readonly body: string };

/**
 * A subagent role's header beyond its name and description, in host-neutral words: what it may do, the
 * skills it starts with, the model and effort it runs on unless the project sets its own, the most turns
 * it takes, and how long the host keeps its prompt cached. Each host adapter writes what its host reads.
 */
export type RoleHeader = {
  readonly tools: readonly Capability[];
  readonly skills: readonly string[];
  readonly model: string;
  readonly effort: string;
  readonly maxTurns: number;
  readonly cacheTtl: string;
};

/** A file beside a prompt folder's main file, by its path inside the folder. */
export type ReferenceFile = { readonly path: string; readonly text: string };

/** A role's folder: its ROLE.md, parsed, and the reference files beside it. A subagent role's has its header; the planner's has none. */
export type RoleFile = PromptFile & { readonly header?: RoleHeader; readonly references: readonly ReferenceFile[] };

/**
 * A skill's optional header fields, from the Agent Skills spec (https://agentskills.io/specification):
 * its license, what it needs from the environment, string metadata such as the MCP server it calls, and
 * the tools it may use, as one space-separated string. Each is kept as written, for the host's SKILL.md.
 */
export type SkillHeader = {
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly allowedTools?: string;
};

export type SkillFile = PromptFile & SkillHeader & { readonly description: string; readonly references: readonly ReferenceFile[] };

/** A rule's folder: its RULE.md's body and the reference files beside it. */
/** A rule: its body, the roles its header names (absent, every role) and the reference files beside it. */
export type RuleFile = { readonly name: string; readonly roles?: readonly RuleRole[]; readonly body: string; readonly references: readonly ReferenceFile[] };
