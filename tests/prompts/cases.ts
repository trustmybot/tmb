// The shape of a skill's case file. Each file in this folder named for a skill (tmb-planning.ts, ...)
// exports one SkillCases: the messages a user would send, and for a function case the check its
// result must pass. The messages are approved by the Human; an agent never edits one to make a
// case pass (tests/agent-run/README.md#prompts).
import type { Tmb } from "../lib/driver.ts";

/**
 * The project a case runs in, each a fresh copy of tests/agent-run/fixtures/shop:
 * - `fresh`: after tmb init only, so the session start says the settings are not set.
 * - `agile`: after init with the settings written in agile mode, base main, check `bun test`.
 * - `truest`: the same in truest mode, with a local origin and a fake gh standing in for GitHub.
 */
export type Setup = "fresh" | "agile" | "truest";

/** A message that should load the skill. */
export type LoadCase = { message: string; setup?: Setup };

/** A near message that should not load the skill, and the neighbour skill it belongs to. */
export type SkipCase = { message: string; neighbour: string; setup?: Setup };

/** One tool call of the session, the subagents' among them. */
export type ToolCall = { name: string; input: Record<string, unknown> };

/** What a function check reads once the session has ended. */
export type Outcome = { tmb: Tmb; calls: ToolCall[]; project: string };

/** A function check's verdict and what it found. */
export type Verdict = { ok: boolean; detail: string };

/** A real task run with the skill, its result judged by `check`. */
export type FunctionCase = { message: string; setup?: Setup; wants: string; check: (outcome: Outcome) => Verdict; baseline?: boolean };

export type SkillCases = {
  /** The skill's folder name under skills/. */
  skill: string;
  /** The project the cases run in, unless a case names its own. */
  setup: Setup;
  /** The role whose header preloads the skill, such as "worker": its agent starts with the skill loaded. */
  preloadedBy?: string;
  /** 3 to 5 situations that should load the skill, said in different words; empty when `preloadedBy` is set, since nothing triggers a preloaded skill. */
  load: LoadCase[];
  /** 2 or 3 near situations that should not, each naming its neighbour. */
  skip: SkipCase[];
  /** A function case, where the skill's output has a shape a check can read. */
  function?: FunctionCase;
  /** Why the skill has no function case, when it has none. */
  noFunction?: string;
};

/** The calls named `name`. */
export function callsNamed(calls: ToolCall[], name: string): ToolCall[] {
  return calls.filter((call) => call.name === name);
}
