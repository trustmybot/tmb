// The command table: every command once, in the order the help lists them. The entry runs a call
// by the table, and the help reads it.
import type { Command, Runtime } from "../program/index.ts";
import { type CommandList, ConfigCommand, DashboardCommand, DoctorCommand, FeatureCommand, FeedbackCommand, FreezeCommand, GraphCommand, HelpCommand, HistoryCommand, HookCommand, IndexCommand, InitCommand, IssueCommand, McpCommand, MigrateCommand, OnboardCommand, PrePushCommand, PurgeCommand, RemoveCommand, RoleCommand, SearchCommand, SkillCommand, SyncCommand, TaskCommand, ToolsCommand, UnfreezeCommand, UpdateCommand } from "../commands/index.ts";

export class CommandTable implements CommandList {
  readonly commands: readonly Command[];
  /** The help, which reads this table. */
  readonly help: HelpCommand;
  private readonly byName: ReadonlyMap<string, Command>;

  constructor(runtime: Runtime) {
    this.help = new HelpCommand(runtime, this);
    this.commands = [
      // Project
      new InitCommand(runtime),
      new OnboardCommand(runtime),
      new ConfigCommand(runtime),
      new RemoveCommand(runtime),
      new PurgeCommand(runtime),
      new FreezeCommand(runtime),
      new UnfreezeCommand(runtime),
      new RoleCommand(runtime),
      new SkillCommand(runtime),
      new MigrateCommand(runtime),
      // Work
      new IssueCommand(runtime),
      new FeatureCommand(runtime),
      new TaskCommand(runtime),
      new SearchCommand(runtime),
      new HistoryCommand(runtime),
      new SyncCommand(runtime),
      // Code
      new GraphCommand(runtime),
      new IndexCommand(runtime),
      new ToolsCommand(runtime),
      // Program
      new DashboardCommand(runtime),
      new UpdateCommand(runtime),
      new DoctorCommand(runtime),
      new FeedbackCommand(runtime),
      this.help,
      // Called by a host or git
      new McpCommand(runtime),
      new HookCommand(runtime),
      new PrePushCommand(runtime),
    ];
    this.byName = new Map(this.commands.map((command) => [command.name, command]));
  }

  get(name: string): Command | undefined {
    return this.byName.get(name);
  }
}
