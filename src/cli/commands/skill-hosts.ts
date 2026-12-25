// The hosts set up in a project that read project skills, as `tmb skill` and the session start use them.
import type { HostAdapter } from "../../adapters/index.ts";
import { hostsSetUp, type ProjectSkillHost, readSettings, type Store } from "../../engine/index.ts";

/** A host that reads project skills: its name, and what its adapter knows of them. */
export type SkillReader = { name: string; skills: ProjectSkillHost };

/** The hosts set up that read project skills, in the order of `hostsSetUp`; one whose adapter knows of none is left out. */
export function skillReaders(store: Store, adapters: readonly HostAdapter[]): SkillReader[] {
  return hostsSetUp(readSettings(store)).flatMap((id) => {
    const adapter = adapters.find((candidate) => candidate.id === id);
    return adapter?.projectSkills === undefined ? [] : [{ name: adapter.name, skills: adapter.projectSkills }];
  });
}
