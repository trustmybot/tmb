// What settles a folder of an installed skill whose files are not the approved ones, in one place, so that
// the session start, `tmb doctor` and `tmb skill restore` give the same step.
import { draftCommandOf, moveAwayStep, type ProjectSkillHost, runningName, SKILL_DRAFTS_DIR, skillFolderStanding, type Store } from "../../engine/index.ts";

/** The command by which the user installs the skill `name`. */
export const installCommandOf = (name: string): string => `${runningName()} skill install ${name} --role <role>`;

/** What settles `folders` of the skill `name`, among which nothing tells its copy. */
export const undecidedAdvice = (name: string, folders: readonly string[]): string => `${moveAwayStep(folders)}, then the user runs \`${installCommandOf(name)}\``;

/**
 * What settles the folder `folder`, from the project, of the skill `name`: an edited copy is approved or
 * put back; one without its SKILL.md, or that tmb's record does not hold, makes way for the approved files.
 */
export function skillFolderAdvice(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, folder: string): string {
  const { skillFile, held, intactElsewhere, editedElsewhere, undecided, origin } = skillFolderStanding(store, hosts, projectDir, name, folder);
  if (undecided.includes(folder)) return undecidedAdvice(name, undecided);
  const install = `the user runs \`${installCommandOf(name)}\``;
  const restore = `run \`${runningName()} skill restore\``;
  if (skillFile && held) {
    const approve = `${install} again to approve the edit`;
    if (origin === null) return approve;
    return `${approve}, or move the folder away and ${restore}; with no other copy, make the draft again with \`${draftCommandOf(origin)}\``;
  }
  const away = `move ${folder} away`;
  if (intactElsewhere) return `${away}, then ${restore}`;
  if (editedElsewhere) return `${away}, then ${install} to approve the edited copy, which is copied there`;
  if (origin !== null) return `${away}, then make the draft again with \`${draftCommandOf(origin)}\`, and ${install}`;
  if (held) return `put its SKILL.md back, then ${install}`;
  return `${away}, then write the skill in ${SKILL_DRAFTS_DIR}/${name}, and ${install}`;
}
