// tmb's own skills: each holds one situational procedure of tmb's harness, written once in
// host-neutral form, which a role loads when its trigger fires so the role's always-loaded prompt
// stays short. Each host adapter writes them in its host's own format.
import { namingProgram } from "../platform/index.ts";
import { type ReferenceFile, SKILL_FILES, type SkillFile } from "./prompt-files.ts";

export type Skill = {
  /** The skill's name, which is also its folder's name: lowercase letters, digits and hyphens. */
  name: string;
  /** Who loads it and when: its trigger, in one line, which the host shows the model to pick it by. */
  description: string;
  /** The procedure, naming the running program in its commands. */
  prompt: string;
  /** The files beside the procedure in the skill's folder, which the procedure links to; none when absent. */
  references?: readonly ReferenceFile[];
};

/** A skill whose prompt and reference files are read when it is written and when its written file is compared, so both name the running program. */
export function skillOf(file: SkillFile): Skill {
  return {
    name: file.name,
    description: file.description,
    get prompt() {
      return namingProgram(file.body);
    },
    get references() {
      return file.references.map((reference) => ({ path: reference.path, text: namingProgram(reference.text) }));
    },
  };
}

export const SKILLS: readonly Skill[] = SKILL_FILES.map(skillOf);
