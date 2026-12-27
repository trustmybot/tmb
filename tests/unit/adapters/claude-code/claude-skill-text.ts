import { TMB_MARK } from "../../../../src/adapters/claude-code/role-files.ts";
import { markedSkillFileText } from "../../../../src/adapters/common/index.ts";
import type { Skill } from "../../../../src/engine/index.ts";

/**
 * The skill as a Claude Code skill file. `references` are the reference files tmb writes beside it, by
 * default all the skill's; a skill with none has no line for them.
 */
export const skillFileText = (skill: Skill, references?: readonly string[]): string => markedSkillFileText(TMB_MARK, skill, references);
