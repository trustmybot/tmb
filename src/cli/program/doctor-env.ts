// What `tmb doctor` works with: the program that runs it, the project it looks at, and the
// outside calls a test replaces (trustmybot/tmb#160). The runtime builds it; doctor's checks read it.
import type { HostAdapter } from "../../adapters/index.ts";
import type { CodeGraphPorts } from "../code-graph-command/index.ts";
import type { Updater } from "../updates/index.ts";
import type { GhResult, GithubRepo, Program } from "../../engine/index.ts";

export type DoctorEnv = {
  program: Program;
  showRecordTitles?: boolean;
  version: string;
  /** The installed file this program runs from; null when it runs from source. */
  installed: string | null;
  /** The program's machine-wide state folder. */
  stateDir: string;
  /** What the check of the code-graph command reads of the process; left out, the process itself. */
  codeGraph?: CodeGraphPorts;
  /** The command that runs this tmb, as init wires it. */
  tmbCommand: readonly string[];
  adapters: readonly HostAdapter[];
  /** Whether this tmb copies the price file on its own. */
  copiesPrices: boolean;
  /** The folder doctor was run in; the project is the one that holds it. */
  cwd: string;
  /** The PATH to look programs up on. */
  path: string;
  platform: NodeJS.Platform;
  isRunning: (pid: number) => boolean;
  /** Another tmb program's version, as its `--version` prints it; null when it does not answer. */
  versionOf: (file: string) => string | null;
  /** Whether `gh` is installed and signed in to github.com. */
  gh: () => { installed: boolean; signedIn: boolean };
  now: () => Date;
  /** What the running tool servers of a project say of its sessions; left out, only recent activity shows a session as open. */
  connections?: Updater["connections"];
  /**
   * The pull requests merged in the repo at `repoDir` since `since`, by number, as GitHub says; `why`
   * when GitHub cannot be asked. Left out, doctor uses git alone (trustmybot/tmb#257).
   */
  mergedPulls?: (repoDir: string, since: string) => { numbers: number[] } | { why: string };
  /**
   * One read of GitHub's REST API for `repo`, through the user's own gh; only GET, so doctor never
   * changes GitHub. Left out, doctor asks GitHub nothing and says it could not check.
   */
  githubApi?: (repoDir: string, repo: GithubRepo, endpoint: string) => GhResult;
};
