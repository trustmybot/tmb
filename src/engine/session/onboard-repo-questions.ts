// Onboard's questions on a repo's own setup: its base branch, its checks, its shared folders, and
// the Human's yes to tmb's line in a pre-push hook that is another tool's.
import { detectBaseBranchWithEvidence } from "../workspace/index.ts";
import { type CheckSuggestion, detectChecks, missingText } from "../gates/index.ts";
import { NO, type Question, type QuestionOption, YES } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder } from "./onboard-options.ts";

/** `repo` is null in a single-repo project; `fallback` is the branch offered when neither the record nor git names one. */
export function baseBranchQuestion(dir: string, repo: string | null, stored: string | null, fallback: string | null): Question {
  const detected = detectBaseBranchWithEvidence(dir);
  const options: QuestionOption[] = [];
  if (stored !== null) options.push({ value: stored, label: stored, detail: "Where pull requests go today", stored: true });
  if (detected !== null && detected.branch !== stored) {
    options.push({ value: detected.branch, label: detected.branch, detail: "The branch git points at", recommended: true, reason: `it is ${detected.from}` });
  } else if (detected !== null) {
    options[0] = { ...options[0]!, recommended: true, reason: `git points at it too: it is ${detected.from}` };
  }
  if (options.length === 0 && fallback !== null) {
    options.push({ value: fallback, label: fallback, detail: "The usual name of a main branch", recommended: true, reason: "git names no branch here, and this is the usual name" });
  }
  const where = repo === null ? "" : ` in ${repo}`;
  return {
    id: onboardQuestionId("base_branch", repo),
    topic: repo === null ? "Base branch" : `${repo} base`,
    leadIn: "",
    question: `Which branch do pull requests${where} merge into?`,
    kind: "pick_one",
    options: inOrder(options),
    found: [],
    other: "another branch's name",
    humanOnly: false,
    asked: "everywhere",
  };
}

/** A suggested check as an option. One whose tool is missing is offered but not recommended, as it would fail at the first close. */
function checkOption({ command, from, proven, missing }: CheckSuggestion): QuestionOption {
  const option = { value: command, label: command };
  if (missing !== undefined) return { ...option, detail: `It needs ${missing.tool}, which is not on this machine` };
  if (!proven) return { ...option, detail: `${from.charAt(0).toUpperCase()}${from.slice(1)}`, recommended: true, reason: `it is ${from}, and not tried here yet` };
  return { ...option, detail: "The project's own files name it", recommended: true, reason: `${from} names it` };
}

/** One line for each missing tool: how to install it, and the checks that wait for it. */
function missingLines(suggestions: readonly CheckSuggestion[]): string[] {
  const waiting = Map.groupBy(suggestions.filter(({ missing }) => missing !== undefined), ({ missing }) => missingText(missing!));
  return [...waiting].map(([text, checks]) => `${text} (for ${checks.map(({ command }) => command).join(", ")})`);
}

export function checksQuestion(dir: string, repo: string | null, stored: string[] | null): Question {
  const detected = detectChecks(dir);
  const suggestions = detected.suggestions.filter(({ command }) => !stored?.includes(command));
  const options: QuestionOption[] = (stored ?? []).map((check) => ({ value: check, label: check, detail: "Runs today", stored: true as const }));
  options.push(...suggestions.map(checkOption));
  options.push({
    value: "none",
    label: "No checks",
    detail: "Nothing catches broken work before the review",
    clears: true,
    ...(stored !== null && stored.length === 0 ? { stored: true as const } : {}),
  });
  const where = repo === null ? "" : ` in ${repo}`;
  return {
    id: onboardQuestionId("checks", repo),
    topic: repo === null ? "Checks" : `${repo} checks`,
    leadIn: "",
    question: `Which commands must pass before work${where} is accepted?`,
    kind: "pick_several",
    options: inOrder(options),
    found: [...missingLines(suggestions), ...detected.notes],
    other: "another shell command",
    humanOnly: false,
    asked: "everywhere",
  };
}

export function sharedFoldersQuestion(repo: string | null, stored: string[] | null): Question {
  const where = repo === null ? "" : ` in ${repo}`;
  return {
    id: onboardQuestionId("shared_folders", repo),
    topic: repo === null ? "Shared folders" : `${repo} folders`,
    leadIn: "",
    question: `Which folders${where} should each copy of the code share?`,
    kind: "pick_several",
    options: inOrder([
      ...(stored ?? []).map((folder) => ({ value: folder, label: folder, detail: "Shared today", stored: true as const })),
      {
        value: "none",
        label: "No shared folders",
        detail: "Each piece of work installs its dependencies again",
        clears: true as const,
        ...(stored !== null && stored.length === 0 ? { stored: true as const } : {}),
      },
    ]),
    found: [],
    other: "a folder's path inside the repo",
    humanOnly: false,
    asked: "everywhere",
  };
}

export const PUSH_GATE_TOPIC = "Push gate";

/** A repo's pre-push hook that is another tool's; `repo` is null in a single-repo project. */
export type AskedHook = { repo: string | null; file: string };

const GATE_OFF = "is another tool's, so the push gate is off there and unreviewed work can be pushed to the base branch";

/** Whether a text is from the push gate's question. */
export const namesHook = (text: string): boolean => text.includes(GATE_OFF);

/** One hook as the push gate's question names it: whose yes covers it, and what stays off without the line. */
export function hookFound({ repo, file }: AskedHook): string {
  return `${repo === null ? "" : `in ${repo}, `}${file} ${GATE_OFF}`;
}

/** The Human's yes to tmb adding its one line to each of `hooks`: one question, whose id and text name every repo it covers. */
export function pushGateQuestion(hooks: readonly AskedHook[]): Question {
  const names = hooks.flatMap(({ repo }) => repo ?? []);
  return {
    id: onboardQuestionId("push_gate", names.length === 0 ? null : names.join(",")),
    topic: PUSH_GATE_TOPIC,
    leadIn: "",
    question: `Add tmb's one line to ${hooks.length === 1 ? "this hook" : "these hooks"}, to check each push?`,
    kind: "consent",
    options: [
      { value: YES, label: "Yes, add the line", detail: "Each push asks tmb first, the rest runs as before" },
      { value: NO, label: "No, leave the hook", detail: "The gate stays off, and nothing changes" },
    ],
    found: hooks.map(hookFound),
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}
