// `tmb code-graph install`: puts the code-graph the Human names in use, or the newest this program takes.
import { parseArgs } from "node:util";
import { type CodeGraphPorts, codeGraphState, installCodeGraph, standingLines, versionOfTag } from "../code-graph-command/index.ts";
import { listed, ParsedCommand, type Runtime, UsageError } from "../program/index.ts";
import { otherCommandLines } from "./doctor/index.ts";

const INSTALL = "install";

/** The version to install; null for the newest. */
type CodeGraphOptions = { readonly version: string | null };

export class CodeGraphCommand extends ParsedCommand<CodeGraphOptions> {
  readonly name = "code-graph";
  readonly summary = "Install code-graph at a version, or the newest";
  readonly listing = listed("Program");
  override readonly actions = [INSTALL];

  constructor(
    private readonly runtime: Runtime,
    /** What differs in a test. */
    private readonly ports: CodeGraphPorts = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb code-graph install [<version>]
                            Install the code-graph release <version>, such as
                            0.1.0-dev.32.gh104, older or newer than the one in use; a
                            running session moves to it at its next tool call. It stays
                            until a release newer than all that are out now, also when
                            you name the one in use, which downloads nothing. With no
                            version, install the newest: tmb-dev takes any, the others
                            the newest inside their range`;
  }

  protected parse(args: readonly string[]): CodeGraphOptions {
    const { positionals } = parseArgs({ args: [...args], options: {}, allowPositionals: true, strict: true });
    const [action, named, ...more] = positionals;
    if (action === undefined) throw new UsageError(`${this.name} needs an action: ${INSTALL}`);
    if (action !== INSTALL) throw this.actionError(action);
    if (more.length > 0) throw new UsageError(`${this.name} ${INSTALL} takes one version, got ${positionals.length - 1}`);
    if (named === undefined) return { version: null };
    const version = versionOfTag(named);
    if (version === null) throw new UsageError(`'${named}' is no code-graph version; name a release such as 0.1.0-dev.32.gh104`);
    return { version };
  }

  protected async execute({ version }: CodeGraphOptions): Promise<number> {
    const { runtime } = this;
    const install = runtime.updaterOptions();
    const ports = { ...runtime.codeGraphPorts(), ...this.ports };
    let problem: string | null;
    try {
      const placed = await installCodeGraph(install, ports, version);
      problem = placed.problem;
      if (placed.done !== null) runtime.out(placed.done);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (problem !== null) runtime.err(`${runtime.program().name} code-graph install: ${problem}`);
    for (const line of standingLines(install, ports)) runtime.out(line);
    if (problem !== null) return 1;
    for (const line of otherCommandLines({ path: runtime.ports.env.PATH ?? "", platform: runtime.ports.platform }, codeGraphState(install, ports))) runtime.out(line);
    return 0;
  }
}
