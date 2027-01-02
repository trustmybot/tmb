// What `tmb role start <role> --resume <question>` runs: the next turn of the conversation that asked, with the answer as its
// prompt. All else is read from the run that asked (ADAPTERS.md, "A role that asks a question").
import { existsSync } from "node:fs";
import { isProcessGone, type ProcessMark, processStateOf } from "../../platform/index.ts";
import { type CommandPair, resumeOf, type RoleRun, subagentRolesOf } from "../../team/index.ts";
import { type Question, REVIEWER, type Run, type StartOptions, type Store, WORKER } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { askedQuestion, type Conversation, conversationOf, overText } from "./questions.ts";
import { reviewLine } from "./review-brief.ts";
import { DEFAULT_MAX_USD, hostedPairOf, type HostStart } from "./role-start.ts";
import { familiesBetween, readSettings } from "../../workspace/index.ts";
import { agentStartLine, roleHostOf, startOnOf } from "./start-on.ts";
import { BILLING_ADVICE, subscriptionRefusal } from "./subscription-routing.ts";
import { taskStartLine } from "./task-brief.ts";

/** A role to continue with the answer to its question `resume`; `maxUsd` limits this start on the API in place of the last one's limit. */
export type RoleContinueRequest = { role: string; resume: string; maxUsd?: number };

const refused = (why: string): HandlerError => new HandlerError("refused", why);

/** The start line of the run that asked, from the record: its task's or its feature branch's for a shipped role, else the role's own with its task's. */
function startLineOf(store: Store, { role, taskId, featureId }: Run): string {
  if (role === WORKER) return taskStartLine(taskId!);
  if (role === REVIEWER) return reviewLine(store.getFeature(featureId!)!.name);
  return [agentStartLine(role), ...(taskId === null ? [] : [taskStartLine(taskId)])].join("\n");
}

function answerPrompt({ question, answer, answeredBy }: Question): string {
  return `The ${answeredBy} answered the question you asked with question_ask, so go on with your work from where you stopped.\n\nYour question: ${question}\n\nThe ${answeredBy}'s answer: ${answer}`;
}

/** The flags that start a role again as `options` did, for a conversation its host no longer has. */
function startFlags(host: string, { model, effort, server, billing, maxUsd, provider, servedBy, quantization, review }: StartOptions): string[] {
  const given: [string, string | undefined][] = [["--review", review], ["--host", host], ["--server", server], ["--model", model], ["--effort", effort], ["--billing", billing], ["--max-usd", maxUsd?.toString()], ["--provider", provider], ["--served-by", servedBy], ["--quantization", quantization]];
  return given.flatMap(([flag, value]) => (value === undefined ? [] : [flag, value]));
}

/**
 * `options` as the role takes them now. A hosted start names the model and the effort that ran only where they differ from what
 * the role runs on by itself, and neither when the role no longer takes them: a stored pair may start where the same pair named
 * for one start is refused. In a role with a range the billing is its configured one, and a model whose own name tmb cannot read
 * goes by the family that stands for it.
 */
function optionsAgain(store: Store, projectDir: string, role: string, { host, folder, options }: Conversation): StartOptions {
  const stored = readSettings(store).role_models?.[host]?.[role];
  const range = stored?.range;
  const { model, effort, server, review } = options;
  if (range === undefined && server !== undefined) return options;
  const { billing, maxUsd } = range === undefined ? options : { billing: stored?.billing, maxUsd: Math.min(options.maxUsd ?? Infinity, stored?.max_usd ?? DEFAULT_MAX_USD) };
  const { provider, servedBy, quantization } = options;
  const openRouter = range !== undefined || provider === undefined ? {} : { provider, ...(servedBy === undefined ? {} : { servedBy }), ...(quantization === undefined ? {} : { quantization }) };
  const paid = billing === undefined ? {} : { billing, ...(maxUsd === undefined ? {} : { maxUsd }), ...openRouter };
  const again = { ...(review === undefined ? {} : { review }), ...paid };
  if (model === undefined || server !== undefined) return again;
  const startsOn = (named: CommandPair) => hostedPairOf(store, projectDir, folder, host, { role, prompt: "", ...paid, ...named });
  const own = startsOn({});
  const ran = { model: model === stored?.model ? own?.model ?? model : model, effort };
  const atEffort = effort === undefined ? {} : { effort };
  const names = [model, ...(range === undefined ? [] : [stored!.model, range[0].model, ...familiesBetween(range), range[1].model])];
  const choices: CommandPair[] = [{}, atEffort, ...names.flatMap((name) => [{ model: name }, { model: name, ...atEffort }])];
  const same = choices.find((named) => {
    const pair = startsOn(named);
    return pair !== undefined && pair.model === ran.model && pair.effort === ran.effort;
  });
  const named = own?.model === ran.model ? {} : { model };
  const whole = { ...named, ...atEffort };
  const nearest = same ?? [whole, named, {}].find((pair) => startsOn(pair) !== undefined);
  // With none left, a stored server takes the start with no pair named, and anywhere else it is refused whatever it names.
  return { ...again, ...(nearest ?? (stored?.server === undefined ? whole : {})) };
}

/** The ordinary start of the work of `run`, and where the answer goes in it. */
function startAgain(store: Store, projectDir: string, run: Run, conversation: Conversation): string {
  const { host, folder } = conversation;
  const { command } = startOnOf(host, run.role, startLineOf(store, { ...run, taskId: run.role === WORKER ? run.taskId : null }), folder, startFlags(host, optionsAgain(store, projectDir, run.role, conversation)));
  const answer = run.role === WORKER || run.role === REVIEWER ? "put the answer in it: the brief of the new run shows the question with its answer" : "put its instructions and the answer in it, as further words after the start line";
  return `Start the ${run.role} again with \`${command}\` and ${answer}`;
}

const processList = (processes: readonly ProcessMark[]): string => `process ${processes.map(({ pid }) => pid).join(" and ")}`;

/** The ordinary start of the work of `run`, also when its host cannot go on with its conversation. */
function ordinaryStart(store: Store, projectDir: string, run: Run): string {
  const conversation = conversationOf(store, projectDir, run);
  return conversation === null ? `Start the ${run.role} again with the answer in its instructions` : startAgain(store, projectDir, run, conversation);
}

/** What to do besides waiting when tmb cannot tell any of the `running` processes from a stranger that took its id; empty when it can. */
function whenStrangers(store: Store, projectDir: string, run: Run, running: readonly ProcessMark[]): string {
  if (running.some((process) => processStateOf(process) !== "unknown")) return "";
  return `. When that is another program, which took the id of a start that ended, this conversation does not go on. ${ordinaryStart(store, projectDir, run)}`;
}

/** Why a run that asked and has no end is not gone on with: its start still runs, or tmb cannot tell and names the start that works either way. */
function notEnded(store: Store, projectDir: string, run: Run): HandlerError {
  const running = (store.runs.startProcesses(run.id) ?? []).filter((process) => !isProcessGone(process));
  if (running.length > 0) return refused(`the start of run ${run.id}, which asked, still runs (${processList(running)}); wait until it exits, then run this again${whenStrangers(store, projectDir, run, running)}`);
  return refused(`run ${run.id}, which asked, has not ended yet, and tmb cannot tell whether its \`role start\` still runs. When it does, wait until it exits, then run this again. When it was stopped, this conversation does not go on. ${ordinaryStart(store, projectDir, run)}`);
}

/** Keeps an answered question for the start `startId`, run by `processes`, until its run is claimed; refused while another start that keeps it runs. */
export function reserveContinuation(store: Store, projectDir: string, questionId: string, startId: string, processes: ProcessMark[]): void {
  store.transaction(() => {
    const { question, run } = askedQuestion(store, questionId);
    const over = store.questions.over(question);
    if (over !== null) throw refused(`question ${question.id} continues nothing: ${overText(over)}`);
    const held = store.questions.reservation(question.id);
    const running = held === null || held.startId === startId ? [] : held.processes.filter((process) => !isProcessGone(process));
    if (running.length > 0) throw refused(`question ${question.id} is not continued twice: another start goes on with it already (${processList(running)}), so wait for that one${whenStrangers(store, projectDir, run, running)}`);
    store.questions.reserve({ kind: "tmb", source: "lifecycle" }, question, { startId, processes });
  });
}

/** How the role goes on. Throws a refusal, which starts nothing, naming what to do instead. */
export function continueStartPlan(store: Store, projectDir: string, { role, resume: id, maxUsd }: RoleContinueRequest): HostStart {
  const { question, run } = askedQuestion(store, id);
  if (run.role !== role) throw refused(`question ${question.id} is the ${run.role}'s and not the ${role}'s; continue it with \`role start ${run.role} --resume ${question.id}\``);
  const over = store.questions.over(question);
  if (over !== null) throw refused(`question ${question.id} continues nothing: ${overText(over)}`);
  if (question.answer === null) throw refused(`question ${question.id} has no answer yet; answer it first with the question_answer tool`);
  if (run.endedAt === null) throw notEnded(store, projectDir, run);
  const conversation = conversationOf(store, projectDir, run);
  const own = subagentRolesOf(store, conversation?.host ?? "").find(({ name }) => name === role);
  if (own === undefined) throw refused(`this project has no role ${role} any more; give its work to another role, with the answer in its instructions`);
  if (conversation === null) throw refused(`the host of run ${run.id} cannot go on with a conversation; start the ${role} again with the answer in its instructions`);
  const { host, hostSessionId, folder, options: kept } = conversation;
  roleHostOf(store, role, host, "--resume");
  if (maxUsd !== undefined && kept.billing === undefined) throw refused("--max-usd limits a start on the API, and the run that asked was not paid by an API key; leave it out");
  if (!existsSync(folder)) throw refused(`the folder the ${role} asked in, ${folder}, is gone, so its conversation does not go on; ${run.taskId === null ? "open its review again with feature_brief" : "reopen its task with task_start"}, which makes the folder again, then start the ${role} again`);
  const resume = resumeOf(host)!;
  if (!resume.holds(hostSessionId)) throw refused(`the host no longer has the conversation of run ${run.id}, so it does not go on. ${startAgain(store, projectDir, run, conversation)}`);
  const settings = readSettings(store);
  const notOnSubscription = settings.quota_balancer ? subscriptionRefusal(kept) : null;
  if (notOnSubscription !== null) throw refused(`The conversation of run ${run.id} ${notOnSubscription}, so it does not go on. ${BILLING_ADVICE} With a subscription pair, start the ${role} anew`);
  if (settings.quota_balancer && run.billing !== "subscription") throw refused("Cannot verify subscription billing for this conversation. Start a new subscription run.");
  const preference = settings.role_models?.[host]?.[role];
  const cap = preference?.range === undefined ? Infinity : preference.max_usd ?? DEFAULT_MAX_USD;
  if (maxUsd !== undefined && !(Number.isFinite(maxUsd) && maxUsd > 0)) throw refused("--max-usd must be a positive number of US dollars");
  if (maxUsd !== undefined && maxUsd > cap) throw refused("a start within the role's range cannot raise the role's spending limit");
  const options: StartOptions = kept.billing === undefined ? kept : { ...kept, maxUsd: Math.min(maxUsd ?? kept.maxUsd ?? DEFAULT_MAX_USD, cap) };
  const { model, effort, server, billing, provider } = options;
  const { model: _model, effort: _effort, ...withoutPair } = own;
  const { review: _review, ...pair } = options;
  const target: RoleRun = { ...withoutPair, ...pair, ...(model === undefined ? {} : { resolvedModel: true }), ...(preference?.range === undefined ? {} : { inRange: true }) };
  return {
    host,
    ...resume.command(target, hostSessionId, answerPrompt(question), folder, projectDir),
    folder,
    line: startLineOf(store, run),
    options,
    resumes: question.id,
    ...(server === undefined ? {} : { local: { server, model: model!, ...(effort === undefined ? {} : { effort }) } }),
    asked: { ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) },
    ...(billing === undefined ? {} : { api: { maxUsd: options.maxUsd!, ...(provider === undefined ? {} : { provider }) } }),
  };
}
