// tmb's own skills: each holds one situational procedure of tmb's harness, written once in
// host-neutral form, which a role loads when its trigger fires so the role's always-loaded prompt
// stays short. Each host adapter writes them in its host's own format.
import { namingProgram } from "../platform/index.ts";
import { SKILL_FILES } from "./prompt-files.ts";
import type { ReferenceFile, SkillFile, SkillHeader } from "./prompt-types.ts";

/** A skill, with the Agent Skills spec's optional header fields its SKILL.md gave, which the host's file carries unchanged. */
export type Skill = SkillHeader & {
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
    ...(file.license === undefined ? {} : { license: file.license }),
    ...(file.compatibility === undefined ? {} : { compatibility: file.compatibility }),
    ...(file.metadata === undefined ? {} : { metadata: file.metadata }),
    ...(file.allowedTools === undefined ? {} : { allowedTools: file.allowedTools }),
    get prompt() {
      return namingProgram(file.body);
    },
    get references() {
      return file.references.map((reference) => ({ path: reference.path, text: namingProgram(reference.text) }));
    },
  };
}

export const SKILLS: readonly Skill[] = SKILL_FILES.map(skillOf);

/** Each former skill name, with the name the skill has now. */
export const FORMER_SKILLS: Readonly<Record<string, string>> = {
  "tmb-self-improving": "tmb-self-improvement",
  "tmb-code-review": "tmb-review",
  "tmb-doc-review": "tmb-review",
  "tmb-system-review": "tmb-review",
  "tmb-planning": "tmb-software-planning",
  "tmb-codebase-upkeep": "tmb-code-cleanup",
  "tmb-truest": "tmb-software-planning",
  "tmb-spec": "tmb-software-planning",
  "tmb-skill-creator": "tmb-prompt-engineering",
};
