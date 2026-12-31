// The command table: every command once, in the order the help lists them. The entry runs a call
// by the table, and the help reads it.
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import type { Command, Runtime } from "../program/index.ts";
import { AfterStartCommand, BotobCommand, BotobCompletionCommand, CodeGraphCommand, type CommandList, ConfigCommand, connectionsOf, DashboardCommand, DoctorCommand, ExplainCommand, FeatureCommand, FeedbackCommand, FreezeCommand, HelpCommand, HistoryCommand, HookCommand, IndexCommand, InitCommand, IssueCommand, LookForUpdateCommand, McpCommand, PlaceCodeGraphCommand, PrePushCommand, PurgeCommand, RemoveCommand, removedCommands, RoleCommand, SearchCommand, SessionCommand, SkillCommand, SyncCommand, TaskCommand, ToolsCommand, UnfreezeCommand, UninstallCommand, UpdateCommand } from "../commands/index.ts";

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
      new ConfigCommand(runtime),
      new RemoveCommand(runtime),
      new PurgeCommand(runtime),
      new FreezeCommand(runtime),
      new UnfreezeCommand(runtime),
      new RoleCommand(runtime, HOST_ADAPTERS, runtime.ports, runtime),
      new SkillCommand(runtime),
      // Work
      new IssueCommand(runtime),
      new FeatureCommand(runtime),
      new TaskCommand(runtime),
      new SearchCommand(runtime),
      new HistoryCommand(runtime),
      new SessionCommand(runtime, (projectDir) => connectionsOf(runtime.updater())(projectDir)),
      new SyncCommand(runtime),
      // Code
      new IndexCommand(runtime),
      ...removedCommands(runtime),
      new ToolsCommand(runtime),
      // Program
      new DashboardCommand(runtime),
      new UpdateCommand(runtime),
      new CodeGraphCommand(runtime),
      new BotobCommand(runtime),
      new UninstallCommand(runtime),
      new DoctorCommand(runtime),
      new FeedbackCommand(runtime),
      new ExplainCommand(runtime),
      this.help,
      // Called by a host, git or tmb itself
      new McpCommand(runtime),
      new HookCommand(runtime),
      new BotobCompletionCommand(runtime),
      new AfterStartCommand(runtime),
      new PrePushCommand(runtime),
      new PlaceCodeGraphCommand(runtime),
      new LookForUpdateCommand(runtime),
    ];
    this.byName = new Map(this.commands.map((command) => [command.name, command]));
  }

  get(name: string): Command | undefined {
    return this.byName.get(name);
  }
}
