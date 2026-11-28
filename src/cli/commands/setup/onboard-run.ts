// `tmb onboard`: asks the questions the workflow needs and stores the answers; it can be run again
// at any time.
import {
  addToForeignHook,
  checkOnboardAnswer,
  DEFAULT_HOST_ROLE,
  foreignHooks,
  handCallLine,
  mergedRoleModels,
  type HostRole,
  MARK_CONTEXT,
  ONBOARD_KINDS,
  type OnboardAnswers,
  onboardAnswers,
  onboardPassedOver,
  onboardQuestionId,
  onboardQuestionnaire,
  onboardQuestionOf,
  openProjectStore,
  type Question,
  type Questionnaire,
  repoDirOf,
  type RepoPolicies,
  requiredMarkOn,
  requireMarkHowTo,
  type ReviewMode,
  type RoleModel,
  type RoleModels,
  runningName,
  type Settings,
  tiedProgram,
  validateRepoName,
  WORKSPACE_REVIEW_MODE,
  workingRepos,
} from "../../../engine/index.ts";
import type { HostAdapter } from "../../../adapters/index.ts";
import type { Ask } from "../../terminal.ts";
import { hostName, noReviewModeLine, notInitialised, reviewModeMissing } from "./lines.ts";
import { type Answered, DEFAULT_PROGRAM_NAME, FALLBACK_BASE_BRANCH, repoModeFlag, SetupError, validatedFlags } from "./options.ts";
import { walkQuestions } from "./questions.ts";
import { SetupRun } from "./run.ts";

/** What onboard stored, for the lines that close the run. */
type Onboarded = {
  readonly recorded: number;
  readonly base: string | null;
  readonly role: HostRole;
  readonly reviewMode: ReviewMode | null;
  readonly repos?: RepoPolicies;
  /** The folders whose pre-push hook, another tool's, the Human said yes to adding tmb's line to. */
  readonly pushGates: readonly string[];
};

export class OnboardRun extends SetupRun {
  async run(): Promise<void> {
    const { projectDir } = this;
    const onboarded = await this.onboard();
    this.printSettings(onboarded.recorded);
    if (onboarded.repos === undefined) this.sayNoBase(onboarded.base);
    if (reviewModeMissing(onboarded.reviewMode, onboarded.repos)) this.out(noReviewModeLine());
    if (onboarded.repos === undefined) this.sayMarkRule(projectDir, onboarded.base);
    else for (const name of workingRepos(onboarded.repos)) this.sayMarkRule(repoDirOf(projectDir, name), onboarded.repos[name]!.base_branch ?? null);
    this.offerPushGate(onboarded.repos ?? null, onboarded.pushGates);
  }

  /** The prompt questions are asked with; null when each takes its default. */
  private ask(): Ask | null {
    return this.flags.yes === true ? null : this.options.ask;
  }

  /** Asks each question, offering the stored value, and stores the answers. Needs a project init has prepared. */
  private async onboard(): Promise<Onboarded> {
    const { projectDir, flags, out } = this;
    const answered = validatedFlags(flags);
    const stored = this.storedSettings();
    if (stored === null || stored.host === null) throw new SetupError(notInitialised());
    const hostId = flags.host ?? stored.host;
    const name = hostName(this.options.adapters, hostId);
    if (hostId !== stored.host && stored.host_roles?.[hostId] === undefined) {
      throw new SetupError(`${name} is not set up in this project; run ${runningName()} init --host ${hostId} first`);
    }
    const ask = this.ask();
    const host = this.options.adapters.find((adapter) => adapter.id === hostId);
    if (!ask) {
      out(
        `${flags.yes === true ? "--yes was given" : "There is no terminal to ask on"}, so each question takes its default, except the review mode, which is yours to choose, and issue sync and each role's model, which stay as they are; ` +
          "--role, --base, --review-mode, --issue-sync, --check, --shared-folder and --role-model set them.",
      );
      if (flags.yes !== true && host?.askHuman?.inSession(this.options.env ?? {}) === true) {
        out(`This runs inside a ${name} session, where the planner asks you these questions itself: ask it to.`);
      }
    }

    // The role is no question: --role sets it, else it stays as it is.
    const role = answered.role ?? stored.host_roles?.[hostId] ?? DEFAULT_HOST_ROLE;
    // The roles' models are asked from the advice of the host being onboarded.
    const questionnaire = onboardQuestionnaire(projectDir, stored, host?.recommendModels);
    if (stored.repos !== null) return this.onboardWorkspace(stored, stored.repos, { id: hostId, role }, answered, ask, questionnaire);
    if (flags.repo !== undefined || flags.exempt === true) throw new SetupError("this project is one repo, so --repo and --exempt are not taken; --base and --check set its settings");

    // A flag answers its question, which is then not asked.
    const flagged = new Set<string>(ONBOARD_KINDS.filter((kind) => kind !== "push_gate" && kind !== "repo_modes" && kind !== "role_model" && answered[kind] !== undefined));
    for (const role of Object.keys(answered.role_models ?? {})) flagged.add(onboardQuestionId("role_model", role));
    const given = await this.walk(questionnaire.questions.filter((question) => !flagged.has(question.id)), ask);
    const base = answered.base_branch ?? given.base_branch ?? stored.base_branch;
    // The review mode is the Human's choice: with no one to ask and no --review-mode, it stays as it is, set or not.
    const reviewMode = answered.review_mode ?? given.review_mode ?? stored.review_mode;
    const checks = answered.checks ?? given.checks;
    // tmb detects no shared folders: none given for none set records nothing.
    const askedFolders = answered.shared_folders ?? given.shared_folders;
    const sharedFolders = stored.shared_folders === null && askedFolders?.length === 0 ? undefined : askedFolders;
    const issueSync = answered.issue_sync ?? given.issue_sync;

    const roleModels = this.roleModels(stored.role_models, given.role_models, answered.role_models);

    const hostRoles = { ...(stored.host_roles ?? {}), [hostId]: role };
    const recorded = this.storeAnswers(
      { host_roles: hostRoles, base_branch: base ?? undefined, review_mode: reviewMode ?? undefined, checks, shared_folders: sharedFolders, issue_sync: issueSync, role_models: roleModels },
      "onboard",
    );
    if (sharedFolders !== undefined) this.shareFolders(this.hostAdapters(stored), sharedFolders);
    this.rewriteRoles(stored, roleModels);
    // A new base branch has its own code graph; init indexed the old one.
    if (base !== null && base !== stored.base_branch) await this.indexCodeGraph();
    return { recorded, base, role, reviewMode, pushGates: given.pushGates };
  }

  /** Walks the questions on the terminal, or gives each its default with none, and sorts the answers into the settings they are for. */
  private async walk(questions: readonly Question[], ask: Ask | null): Promise<OnboardAnswers> {
    // The Human's yes to a hook is --add-push-gate when given, which the run's end reads.
    const asked = this.flags.addPushGate === true ? questions.filter((question) => onboardQuestionOf(question.id)?.kind !== "push_gate") : questions;
    return onboardAnswers(await walkQuestions(ask, asked, this.out, checkOnboardAnswer, onboardPassedOver));
  }

  /**
   * The roles' models with the answers and then the flags applied: a pair sets a role's own, null
   * takes it away. Undefined when neither names a role, so the setting stays as it is.
   */
  private roleModels(stored: RoleModels | null, given: Record<string, RoleModel | null>, flagged: Record<string, RoleModel | null> | undefined): RoleModels | undefined {
    const changes = { ...given, ...(flagged ?? {}) };
    return Object.keys(changes).length === 0 ? undefined : mergedRoleModels(stored, changes);
  }

  /** Rewrites each host's role files when the roles' models changed, so each role runs on its own. */
  private rewriteRoles(stored: Settings, roleModels: RoleModels | undefined): void {
    if (roleModels !== undefined && JSON.stringify(roleModels) !== JSON.stringify(stored.role_models)) this.writeRoles(this.hostAdapters(stored));
  }

  /** The adapters of the hosts set up in the project. */
  private hostAdapters(stored: Settings): HostAdapter[] {
    const ids = new Set([...Object.keys(stored.host_roles ?? {}), ...(stored.host === null ? [] : [stored.host])]);
    return this.options.adapters.filter((adapter) => ids.has(adapter.id));
  }

  /**
   * onboard in a workspace: the review mode as in a single-repo project, then each repo's base
   * branch, checks and shared folders. Flags set the repo --repo names, or the only repo tmb works
   * in; on a terminal with no --repo, each repo tmb works in is asked in turn.
   */
  private async onboardWorkspace(stored: Settings, before: RepoPolicies, host: { id: string; role: HostRole }, answered: Answered, ask: Ask | null, questionnaire: Questionnaire): Promise<Onboarded> {
    const { flags } = this;
    const working = workingRepos(before);
    const repoMode = flags.repo !== undefined && flags.reviewMode !== undefined ? repoModeFlag(flags.reviewMode) : null;
    let targets: string[];
    if (flags.repo !== undefined) {
      const repo = validateRepoName(flags.repo);
      if (before[repo] === undefined) throw new SetupError(`no repo ${JSON.stringify(flags.repo)} in this workspace; its repos are ${Object.keys(before).join(", ") || "none"}, and ${runningName()} init finds new ones`);
      if (before[repo]!.git === false) throw new SetupError(`the folder ${repo} is not a repo, so it takes no policy; once it is a repo, ${runningName()} init records it as one`);
      targets = [repo];
    } else if (answered.base_branch !== undefined || answered.checks !== undefined || answered.shared_folders !== undefined || flags.exempt === true) {
      if (working.length !== 1) throw new SetupError(`this workspace has ${working.length} repos tmb works in (${working.join(", ") || "none"}); name the one --base, --check, --shared-folder or --exempt sets with --repo`);
      targets = working;
    } else {
      targets = ask === null ? [] : working;
    }

    // Asked: the workspace's questions no flag answers, and of each repo the flags or the terminal reach, the ones no flag answers.
    // A repo's own review mode is asked only on a terminal (trustmybot/tmb#216); --review-mode with --repo sets it.
    // The workspace's mode is asked once; a mode per repo is offered once, and asked of each repo only on a yes.
    const ownModes = repoMode === null && ask !== null && targets.length > 0 && flags.exempt !== true;
    const questions = questionnaire.questions.filter((question) => {
      const { kind, about } = onboardQuestionOf(question.id)!;
      if (kind === "push_gate") return true;
      if (kind === "repo_modes") return ownModes;
      if (kind === "role_model") return answered.role_models?.[about!] === undefined;
      if (about === null) return answered[kind] === undefined;
      if (!targets.includes(about) || flags.exempt === true) return false;
      return kind === "review_mode" ? ownModes : answered[kind] === undefined;
    });
    const given = await this.walk(questions, ask);
    const reviewMode = answered.review_mode ?? given.review_mode ?? stored.review_mode;

    const repos: RepoPolicies = { ...before };
    for (const repo of targets) {
      const policy = before[repo]!;
      if (flags.exempt === true) {
        repos[repo] = { ...policy, exempt: true };
        continue;
      }
      const own = given.repos[repo] ?? {};
      const base = answered.base_branch ?? own.base_branch ?? policy.base_branch ?? FALLBACK_BASE_BRANCH;
      const checks = answered.checks ?? own.checks ?? policy.checks ?? [];
      const sharedFolders = answered.shared_folders ?? own.shared_folders ?? policy.shared_folders;
      // A no to the offer takes the repo's own mode away, so it follows the workspace's; an offer no one answered leaves it.
      const ownMode =
        repoMode !== null
          ? repoMode.mode
          : given.repo_modes === false || own.review_mode === WORKSPACE_REVIEW_MODE
            ? undefined
            : (own.review_mode ?? policy.review_mode);
      repos[repo] = {
        base_branch: base,
        checks,
        ...(sharedFolders === undefined || sharedFolders.length === 0 ? {} : { shared_folders: sharedFolders }),
        ...(ownMode === undefined ? {} : { review_mode: ownMode }),
      };
    }

    const issueSync = answered.issue_sync ?? given.issue_sync;
    const roleModels = this.roleModels(stored.role_models, given.role_models, answered.role_models);
    const hostRoles = { ...(stored.host_roles ?? {}), [host.id]: host.role };
    const recorded = this.storeAnswers({ host_roles: hostRoles, review_mode: reviewMode ?? undefined, repos, issue_sync: issueSync, role_models: roleModels }, "onboard");
    this.rewriteRoles(stored, roleModels);
    // A repo with a new base branch, or newly worked in, has its own code graph to index.
    for (const repo of workingRepos(repos)) {
      if (repos[repo]!.base_branch !== before[repo]?.base_branch || before[repo]?.exempt === true) {
        await this.indexCodeGraph(this.repoOfPolicy(repo, repos[repo]!));
      }
    }
    return { recorded, base: null, role: host.role, reviewMode, repos, pushGates: given.pushGates };
  }

  private sayNoBase(base: string | null): void {
    if (base === null) this.out(`No base branch is set: this folder is not a git work tree. Run ${runningName()} onboard --base <branch> to set one.`);
  }

  /**
   * A pre-push hook that is another tool's, as husky and lefthook write, leaves the push gate off
   * (trustmybot/tmb#184). tmb adds its one line to it only with the Human's yes: --add-push-gate,
   * or a yes to onboard's question on the terminal; --yes does not give it. With neither, it says the gate is off.
   */
  private offerPushGate(repos: RepoPolicies | null, agreed: readonly string[]): void {
    const { projectDir, flags, out } = this;
    const hooks = foreignHooks(projectDir, repos);
    if (hooks.length === 0) return;
    const program = this.tiedProgramName() ?? this.options.program?.name ?? DEFAULT_PROGRAM_NAME;
    for (const hook of hooks) {
      // A hook in another language is left alone: tmb says how to call the gate from it.
      if (hook.program !== null) {
        out(handCallLine(hook, program, projectDir));
        continue;
      }
      const yes = flags.addPushGate === true || agreed.includes(hook.dir);
      out(yes ? addToForeignHook(hook, program, projectDir) : `The push gate stays off in ${hook.dir}: its pre-push hook ${hook.file} is another tool's. \`${program} onboard --add-push-gate\` adds tmb's one line to it.`);
    }
  }

  /** The program the project is tied to, by name, as the line tmb adds to another tool's hook calls it. */
  private tiedProgramName(): string | null {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) return null;
    try {
      return tiedProgram(opened.store)?.program ?? null;
    } finally {
      opened.store.close();
    }
  }

  /** Whether the base branch's protection requires tmb's mark on GitHub, and how to turn it on; nothing when origin is no GitHub repository. */
  private sayMarkRule(repoDir: string, base: string | null): void {
    const { out } = this;
    if (base === null) return;
    const answer = requiredMarkOn(repoDir, base);
    if (answer === null) return;
    if ("unknown" in answer) {
      out(`tmb could not tell whether branch protection on ${base} requires ${MARK_CONTEXT}: ${answer.unknown}`);
      return;
    }
    if (answer.required) {
      out(`Branch protection on ${base} requires ${MARK_CONTEXT}, the mark tmb sets on GitHub on each commit it reviewed.`);
      return;
    }
    out(`${requireMarkHowTo(base)} GitHub offers this rule on a private repository only on its paid plans.`);
  }
}
