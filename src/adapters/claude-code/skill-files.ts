// Claude Code reads a project's skills from .claude/skills/<name>/SKILL.md, with the skill's reference
// files beside it. The writing, the marking and the reference files are common to hosts; this file gives
// Claude Code's folder and tmb's mark on its files.
import { SkillFiles as MarkedSkillFiles } from "../common/index.ts";
import { FILES } from "./host.ts";
import { TMB_MARK } from "./role-files.ts";

/** tmb's skill files in the project's .claude/skills. */
export class SkillFiles extends MarkedSkillFiles {
  constructor() {
    super({ skillsDir: FILES.skillsDir, skillFile: FILES.skillFile, mark: TMB_MARK });
  }
}
