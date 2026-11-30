// Onboard's questions on a repo's own setup: its base branch, its checks, its shared folders, and
// the Human's yes to tmb's line in a pre-push hook that is another tool's.
import { detectBaseBranchWithEvidence } from "../workspace/index.ts";
import { detectChecks } from "../gates/index.ts";
import { NO, type Question, type QuestionOption, YES } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder } from "./onboard-options.ts";

/** `repo` is null in a single-repo project; `fallback` is the branch offered when neither the record nor git names one. */
export function baseBranchQuestion(dir: string, repo: string | null, stored: string | null, fallback: string | null): Question {
  const detected = detectBaseBranchWithEvidence(dir);
  const options: QuestionOption[] = [];
  if (stored !== null) options.push({ value: stored, label: stored, detail: "The branch pull requests merge into today.", stored: true });
  if (detected !== null && detected.branch !== stored) {
    options.push({ value: detected.branch, label: detected.branch, detail: "The branch git points at.", recommended: true, reason: `it is ${detected.from}` });
  } else if (detected !== null) {
    options[0] = { ...options[0]!, recommended: true, reason: `git points at it too: it is ${detected.from}` };
  }
  if (options.length === 0 && fallback !== null) {
    options.push({ value: fallback, label: fallback, detail: "The usual name of a repo's main line.", recommended: true, reason: "git names no branch here, and this is the usual name" });
  }
  const where = repo === null ? "" : ` in the repo ${repo}`;
  return {
    id: onboardQuestionId("base_branch", repo),
    topic: repo === null ? "Base branch" : `${repo} base`,
    leadIn: `tmb starts every piece of work${where} from one branch and opens its pull requests into the same branch: the base branch.`,
    question: `Which branch do pull requests${where} merge into?`,
    kind: "pick_one",
    options: inOrder(options),
    found: detected === null ? [] : [`git points at the branch ${detected.branch} (${detected.from})`],
    other: "another branch's name",
    humanOnly: false,
    asked: "terminal",
  };
}

export function checksQuestion(dir: string, repo: string | null, stored: string[] | null): Question {
  const detected = detectChecks(dir);
  const options: QuestionOption[] = (stored ?? []).map((check) => ({ value: check, label: check, detail: "Runs today before a piece of work is accepted.", stored: true as const }));
  for (const check of detected) {
    if (stored?.includes(check)) continue;
    options.push({ value: check, label: check, detail: "A command the project's own files name.", recommended: true, reason: "the project already runs it" });
  }
  options.push({
    value: "none",
    label: "No checks",
    detail: "tmb accepts work without running anything, so nothing catches a broken change before the review.",
    clears: true,
    ...(stored !== null && stored.length === 0 ? { stored: true as const } : {}),
  });
  const where = repo === null ? "" : ` in the repo ${repo}`;
  return {
    id: onboardQuestionId("checks", repo),
    topic: repo === null ? "Checks" : `${repo} checks`,
    leadIn: `Checks are the shell commands, such as the tests and the linter, that must pass before tmb accepts a piece of work${where}.`,
    question: `Which commands should run as checks${where}?`,
    kind: "pick_several",
    options: inOrder(options),
    found: detected.length === 0 ? ["no command in the project's files"] : detected.map((check) => `the command \`${check}\``),
    other: "another shell command",
    humanOnly: false,
    asked: "terminal",
  };
}

export function sharedFoldersQuestion(repo: string | null, stored: string[] | null): Question {
  const where = repo === null ? "" : ` in the repo ${repo}`;
  return {
    id: onboardQuestionId("shared_folders", repo),
    topic: repo === null ? "Shared folders" : `${repo} folders`,
    leadIn: `Each piece of work${where} is done in its own copy of the repo. Shared folders are the folders, such as the dependency folders node_modules or .venv, that every copy links from the main folder instead of installing them again.`,
    question: `Which folders${where} should every copy link from the main folder?`,
    kind: "pick_several",
    options: inOrder([
      ...(stored ?? []).map((folder) => ({ value: folder, label: folder, detail: "Linked into every copy today.", stored: true as const })),
      {
        value: "none",
        label: "No shared folders",
        detail: "Every copy starts without the dependencies, and each piece of work installs them again.",
        clears: true as const,
        ...(stored !== null && stored.length === 0 ? { stored: true as const } : {}),
      },
    ]),
    found: [],
    other: "a folder's path inside the repo",
    humanOnly: false,
    asked: "terminal",
  };
}

/** The Human's yes to tmb adding its one line to a pre-push hook that is another tool's. */
export function pushGateQuestion(dir: string, file: string): Question {
  return {
    id: onboardQuestionId("push_gate", dir),
    topic: "Push gate",
    leadIn: `tmb's push gate stops a push that would put work no one reviewed on the base branch. It runs from git's pre-push hook, and in ${dir} that hook, ${file}, is another tool's, so the gate is off there.`,
    question: "Should tmb add its one line to that hook?",
    kind: "consent",
    options: [
      { value: YES, label: "Yes, add the line", detail: "Every push from there asks tmb first; the rest of the hook runs as before." },
      { value: NO, label: "No, leave the hook", detail: "The gate stays off there: a push reaches the remote without tmb's review." },
    ],
    found: [],
    other: null,
    humanOnly: true,
    asked: "terminal",
  };
}
