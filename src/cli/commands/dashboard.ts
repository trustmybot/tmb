// `tmb dashboard`: serve the record as a local web page.
import path from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_PORT, startDashboard } from "../../dashboard/index.ts";
import { projectRootOf } from "../../engine/index.ts";
import { remoteIssueWriter, syncTrigger } from "../../syncer/index.ts";
import { listed, noArguments, ParsedCommand, type Runtime } from "../program/index.ts";

/** The highest port a dashboard may serve on. */
const MAX_PORT = 65535;

type DashboardOptions = { readonly port: number; readonly project: string | undefined };

export class DashboardCommand extends ParsedCommand<DashboardOptions> {
  readonly name = "dashboard";
  readonly summary = "Open the dashboard";
  readonly listing = listed("Program");

  constructor(private readonly runtime: Runtime) {
    super();
  }

  usage(): string {
    return `  tmb dashboard [--port <n>] [--project <dir>]
                            Serve the record as a local web page, on port ${DEFAULT_PORT}
                            unless named; 0 picks a free one`;
  }

  /** The project the call names with `--project`, so the hand-over asks about that project's record; null when it names none. */
  projectOf(args: readonly string[]): string | null {
    const flag = args.findIndex((arg) => arg === "--project" || arg.startsWith("--project="));
    if (flag < 0) return null;
    const value = args[flag]!.includes("=") ? args[flag]!.slice("--project=".length) : args[flag + 1];
    return value ? projectRootOf(path.resolve(this.runtime.cwd(), value)) : null;
  }

  protected parse(args: readonly string[]): DashboardOptions {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: { port: { type: "string" }, project: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
    noArguments(this.name, positionals);
    const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) throw new Error(`--port must be a whole number from 0 to ${MAX_PORT}, got ${values.port}`);
    return { port, project: values.project };
  }

  protected async execute({ port, project }: DashboardOptions): Promise<number> {
    const projectDir = projectRootOf(project ?? this.runtime.cwd());
    // The Human's change to a mirrored issue is written to its remote first, through the syncer.
    // A page's reads bring the remote's changes in first, at most once a floor, as the planner's reads do.
    const dashboard = startDashboard({ projectDir, port, remoteIssues: remoteIssueWriter(projectDir), onRecordRead: syncTrigger() });
    this.runtime.out(`tmb dashboard for ${projectDir}: ${dashboard.url}`);
    this.runtime.out("Press Ctrl+C to stop.");
    await this.runtime.untilStopped();
    await dashboard.stop();
    return 0;
  }
}
