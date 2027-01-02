// `tmb role`: list each role's permissions in this project, grant or revoke one, and start a role on its own host.
import { parseArgs } from "node:util";
import { quotaRecorderHost, recordClaudeQuota, HOST_ADAPTERS, type HostAdapter, roleFilesNotWritten, type RoleFilesWrite, writeRoleFiles, OPENROUTER_KEY, OPENROUTER_KEYCHAIN_ITEM } from "../../adapters/index.ts";
import { API_BILLING, DEFAULT_MAX_USD, type RoleChangeResult, type RoleContinueRequest, type RoleStartRequest, type RoleView, PANEL_REVIEW, PLANNER_ROLE, REVIEW_STRATEGIES, REVIEWER, runningName, type Store, WORKER, OPENROUTER } from "../../engine/index.ts";
import { listed, parseWithJson, UsageError } from "../program/index.ts";
import { type RoleStartPorts, type RoleStartPrices, RoleStarter } from "./role-start.ts";
import { JSON_NOTE, RecordCommand, type RecordContext, type RecordRequest } from "./record.ts";

/** One role's line: its permissions, a granted one marked +, a revoked one listed after a -. */
function roleLine(view: RoleView): string {
  const permissions = view.permissions.map((permission) => (view.granted.includes(permission) ? `+${permission}` : permission));
  const revoked = view.revoked.map((permission) => `-${permission}`);
  const changed = view.granted.length + view.revoked.length > 0 ? "  (changed)" : "";
  return `${view.role}${changed}\n  ${[...permissions, ...revoked].join(" ")}`;
}

/** The roles whose brief holds their work, so their start takes a start line and nothing after it. */
const BRIEFED_ROLES: readonly string[] = [WORKER, REVIEWER];

/** Where the user puts each host's API key, as the usage names it. */
const API_KEY_VARIABLES = HOST_ADAPTERS.flatMap(({ name, apiKey }) => (apiKey === undefined ? [] : [`${apiKey.variable} for ${name}`])).join(" or ");

/** What a reviewer may be started for: a review of its own, or its part in a panel review. */
const STARTED_REVIEWS = [...REVIEW_STRATEGIES, PANEL_REVIEW] as const;

/** The argument that stands for what standard input holds. */
const STDIN_ARGUMENT = "-";

/** An amount as `--max-usd` takes it: digits, with a decimal part or none. */
const DOLLARS = /^\d+(?:\.\d+)?$/u;

/** The options `--resume` takes beside it: everything else of the start is read from the run that asked. */
const BESIDE_RESUME: readonly string[] = ["resume", "max-usd"];

/** The amount of `--max-usd`; refused when it is no positive amount. */
function dollarsOf(maxUsd: string): number {
  if (!(DOLLARS.test(maxUsd) && Number(maxUsd) > 0)) throw new UsageError(`--max-usd takes a positive number of US dollars, such as 2.50, got ${JSON.stringify(maxUsd)}`);
  return Number(maxUsd);
}

/** A start's request, its prompt the start line alone, and the instructions typed after the start line. */
function startRequest(args: readonly string[]): { request: RoleStartRequest; instructions: string[] } | { resumed: RoleContinueRequest } {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      review: { type: "string" },
      host: { type: "string" },
      server: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      billing: { type: "string" },
      "max-usd": { type: "string" },
      provider: { type: "string" },
      "served-by": { type: "string" },
      quantization: { type: "string" },
      resume: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const [role, ...rest] = positionals;
  if (role === undefined) throw new UsageError("role start needs a role and its start line");
  if (values.resume !== undefined) {
    const more = [...rest, ...Object.keys(values).filter((option) => !BESIDE_RESUME.includes(option)).map((option) => `--${option}`)];
    if (more.length > 0) throw new UsageError(`role start <role> --resume <question> reads the rest from the run that asked and takes --max-usd alone beside it, got ${more.join(" ")}`);
    return { resumed: { role, resume: values.resume, ...(values["max-usd"] === undefined ? {} : { maxUsd: dollarsOf(values["max-usd"]) }) } };
  }
  const isPlanner = role === PLANNER_ROLE;
  const prompt = isPlanner ? rest.join(" ") : rest[0];
  const instructions = isPlanner ? [] : rest.slice(1);
  if (prompt === undefined) throw new UsageError("role start needs a role and its start line");
  if (BRIEFED_ROLES.includes(role) && instructions.length > 0) throw new UsageError(`the ${role} starts with its start line alone, as its brief holds its work, got ${JSON.stringify(instructions.join(" "))} after it`);
  const review = STARTED_REVIEWS.find((each) => each === values.review);
  if (values.review !== undefined && review === undefined) throw new UsageError(`--review takes ${REVIEW_STRATEGIES.join(" or ")}, or ${PANEL_REVIEW} with --host, got ${JSON.stringify(values.review)}`);
  if (!isPlanner && values.server !== undefined && values.model === undefined) {
    throw new UsageError(values.effort === undefined ? "--server <url> and --model <name> must be given together" : "--effort needs --server <url> and --model <name>");
  }
  const { billing, "max-usd": maxUsd, provider, "served-by": servedBy, quantization } = values;
  if (billing !== undefined && billing !== API_BILLING) throw new UsageError(`--billing takes ${API_BILLING} alone, got ${JSON.stringify(billing)}; left out, the start is paid as its role's pair or its host says`);
  if (provider !== undefined && provider !== OPENROUTER) throw new UsageError(`--provider takes ${OPENROUTER} alone, got ${JSON.stringify(provider)}; left out, the start runs on its role's pair or its host's own provider`);
  return {
    request: {
      role,
      prompt,
      ...(review === undefined ? {} : { review }),
      ...(values.host === undefined ? {} : { host: values.host }),
      ...(values.server === undefined ? {} : { server: values.server }),
      ...(values.model === undefined ? {} : { model: values.model }),
      ...(values.effort === undefined ? {} : { effort: values.effort }),
      ...(billing === undefined ? {} : { billing }),
      ...(maxUsd === undefined ? {} : { maxUsd: dollarsOf(maxUsd) }),
      ...(provider === undefined ? {} : { provider }),
      ...(servedBy === undefined ? {} : { servedBy }),
      ...(quantization === undefined ? {} : { quantization }),
    },
    instructions,
  };
}

export class RoleCommand extends RecordCommand {
  readonly name = "role";
  readonly summary = "List, grant and revoke each role's permissions, or start a role on its own host";
  readonly listing = listed("Project");
  override readonly actions = ["list", "grant", "revoke", "start", "quota"] as const;

  constructor(
    context: RecordContext,
    /** The hosts tmb knows; the project's own come from its settings. */
    private readonly adapters: readonly HostAdapter[] = HOST_ADAPTERS,
    private readonly ports: RoleStartPorts = { env: process.env, stdin: process.stdin, readStdin: () => Bun.stdin.text(), once: (signal, listener) => void process.once(signal, listener) },
    private readonly prices?: RoleStartPrices,
  ) {
    super(context);
  }

  usage(): string {
    return `  tmb role list             List each role's permissions in this project; a role the project
                            changed is marked, a granted permission with + and a revoked one with -
  tmb role grant <role> <permission>
                            Give a role a permission (the user only, on a terminal)
  tmb role revoke <role> <permission>
                            Take a permission away from a role (the user only, on a terminal)
  tmb role quota ${quotaRecorderHost}
                            Record subscription usage from status line JSON on stdin
  tmb role start <role> <start line> [<instructions>...] [--host <id>] [--review <standard|deep>] [--model <model>] [--effort <effort>] [--server <url>]
                            [--billing api] [--max-usd <amount>] [--provider openrouter] [--served-by <company>] [--quantization <name>]
                            Run a role in its work folder, record the host's report, print its final
                            answer and exit with its exit code. A brief's startOn holds the command.
                            With Quota Balancer (quota_balancer) enabled, tmb automatically selects a subscription
                            for an unpinned worker or reviewer. Explicit false restricts them to
                            the planner's host. Other starts need --host or role_hosts.
                            Panel reviews always require --review panel --host <id>.
                            For a worker, get startLine and startOn from ${runningName()} task brief <id> --json.
                            --host <id> names the host for this start alone, winning over role_hosts
                            and writing no setting, on the user's word.
                            --model <model> and --effort <effort>, together or either alone, run
                            the role on that model and effort for this start alone. A family
                            such as opus uses the selected provider's latest available model or its
                            native alias. A brief with modelRange gives the two ends the pair
                            must lie within.
                            The start writes no setting and reports a different model if the
                            host ran one.
                            With --server <url>, --model names a model of that local model server
                            instead, and is required.
                            --billing api runs this start alone on the user's own API key, read from
                            ${API_KEY_VARIABLES}, on the user's word: a missing key is
                            refused, and nothing falls back to the subscription. --max-usd <amount>
                            is the most the run may spend, in US dollars, $${DEFAULT_MAX_USD} when neither it nor
                            the role's pair says.
                            --provider openrouter runs this start alone on the user's own OpenRouter
                            key, read from ${OPENROUTER_KEY.variable}, else on macOS from the
                            Keychain item ${OPENROUTER_KEYCHAIN_ITEM}. --model is then
                            OpenRouter's own full ID, maker/model, and is required unless the
                            role's pair is on OpenRouter. The limit counts what OpenRouter reports
                            that each request really cost.
                            --served-by <company> and --quantization <name> pin who serves the
                            model, on a host that can send them.
                            The start line is the prompt's first line. For a role the project
                            created, what it is to do comes after the start line, as further
                            arguments; tmb puts it on the lines after the start line. A lone -
                            among them stands for what standard input holds, which is read
                            only then
  tmb role start <role> --resume <question> [--max-usd <amount>]
                            Continue a role that asked a question with question_ask and ended to
                            wait, once question_answer saved the answer: its next turn in the same
                            conversation, on the host, model, folder and billing of the run that
                            asked. Its limit counts anew. Refused for a question with no answer,
                            and where the conversation cannot go on, naming what to do instead
  tmb role start reviewer feature=<name> --review panel --host <id> [--model <model>] [--effort <effort>]
                            Run a panel review's reviewer on one of the hosts the panel names, whatever
                            role_hosts says, for the report or the answer that host owes now;
                            feature_brief's panel gives the whole command
  tmb role start planner --host <id> --server <url> --model <name> [--effort <effort>] [<first words>...]
                            Open an interactive planner session on a local model server on a host
                            whose adapter supports it, with optional first words as its opening
                            prompt. Roles run on the session's local server, whatever their
                            billing. A role's own local server or range takes priority.
                            Local starts send no credentials. Leaves out other MCP servers where
                            the host allows it, and built-in tools outside the host's core set. Of tmb's own tools
                            outside the planner's short list (such as doc, rules, paper, skill_eval,
                            feedback and most code-graph tools) it leaves out only the definitions:
                            the planner reaches each one its role may use by name with tool_call.
                            On Codex, runs with approval_policy="on-request" in the workspace-write
                            sandbox, so starting a role asks once to escalate past the sandbox,
                            which blocks the network and cannot hold a second Codex
${JSON_NOTE}`;
  }

  override async run(args: readonly string[]): Promise<number> {
    const [action, ...rest] = args;
    if (action === "quota") {
      if (rest.length !== 1 || rest[0] !== quotaRecorderHost || this.ports.stdin.isTTY) {
        throw new UsageError(`Pipe status line JSON to tmb role quota ${quotaRecorderHost}`);
      }
      await recordClaudeQuota(await this.ports.readStdin(), this.ports.env);
      return 0;
    }
    if (action !== "start") return super.run(args);
    const asked = startRequest(rest);
    const starter = new RoleStarter(this.context.output, this.adapters, this.ports, this.prices);
    if ("resumed" in asked) return starter.start(this.context.cwd(), asked.resumed);
    const { request, instructions } = asked;
    const prompt = [request.prompt, ...(await this.instructionLines(instructions))].filter((part) => part.trim() !== "").join("\n");
    return starter.start(this.context.cwd(), { ...request, prompt });
  }

  /**
   * The lines after the start line: the arguments joined with spaces, and what standard input holds where a lone
   * `-` stands among them. With no `-` standard input is not read, as a planner's shell may leave it open for good.
   */
  private async instructionLines(instructions: readonly string[]): Promise<string[]> {
    const at = instructions.indexOf(STDIN_ARGUMENT);
    if (at === -1) return [instructions.join(" ")];
    if (instructions.includes(STDIN_ARGUMENT, at + 1)) throw new UsageError(`role start reads standard input once, got more than one ${STDIN_ARGUMENT} argument`);
    return [instructions.slice(0, at).join(" "), (await this.ports.readStdin()).trim(), instructions.slice(at + 1).join(" ")];
  }

  protected parse(args: readonly string[]): RecordRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "list": {
        const { values, positionals } = parseWithJson(rest, {});
        if (positionals.length > 0) throw new UsageError("role list takes no arguments");
        return { operation: "team_role_list", input: {}, json: values.json === true, format: (views: RoleView[]) => views.map(roleLine).join("\n") };
      }
      case "grant":
      case "revoke": {
        const { values, positionals } = parseWithJson(rest, {});
        const [role, name, ...extra] = positionals;
        if (role === undefined || name === undefined || extra.length > 0) throw new UsageError(`role ${action} needs a role and one permission`);
        const format = (result: RoleChangeResult) =>
          result.changed
            ? `${action === "grant" ? "Granted" : "Revoked"} ${name} ${action === "grant" ? "to" : "from"} ${role}.\n${roleLine(result.role)}`
            : `${role} ${action === "grant" ? "already holds" : "does not hold"} ${name}; nothing was recorded.\n${roleLine(result.role)}`;
        return { operation: "team_role_permission_set", input: { for_role: role, permission: name, change: action }, json: values.json === true, format };
      }
      default:
        throw this.actionError(action);
    }
  }

  /**
   * A grant or revoke that changed the role's permissions rewrites the agent files of each host the
   * project is set up for, as the tool server does after team_role_permission_set, so the host offers the role
   * the tools its permissions now allow.
   */
  protected override afterRun(store: Store, projectDir: string, request: RecordRequest, result: unknown): void {
    if (request.operation !== "team_role_permission_set" || !(result as RoleChangeResult).changed) return;
    let writes: RoleFilesWrite[];
    try {
      writes = writeRoleFiles(store, projectDir, this.adapters);
    } catch (error) {
      // The change is recorded and printed already, so a failed read must not fail the command.
      this.context.output.err(`${runningName()} role: ${roleFilesNotWritten(error instanceof Error ? error.message : String(error))}`);
      return;
    }
    for (const write of writes) {
      // The change is recorded either way; the Human learns which files did not follow it.
      if ("error" in write) this.context.output.err(`${runningName()} role: ${roleFilesNotWritten(write.error, write.host)}`);
      // Only the files the change rewrote are named; the rest already matched.
      else if (!request.json) for (const line of write.lines.filter((line) => !line.endsWith("nothing to change."))) this.context.output.out(line);
    }
  }
}
