// The lists a project's remotes hold, its labels, issue types and issue fields, or tmb's own: what
// setup recommends for each repo, and the one question whose answer an older session's card gives. Built from the lists kept in the record, never from the remote.
import type { Store } from "../record/index.ts";
import {
  DEFAULT_LABEL_LIST,
  FROM_REMOTE,
  type FromRemote,
  fieldsOf,
  keptListsOf,
  reposWithNoLabels,
  type RemoteLists,
  type RemoteSettings,
  type Settings,
  settingsFromRemoteLists,
  TRIAGE_LABEL,
  typesOf,
} from "../workspace/index.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder } from "./onboard-options.ts";
import type { Question } from "./questionnaire.ts";

/** A repo with no label list, with its remote's kept lists and what they convert to; `repo` null is the project folder. */
export type ListsRead = { repo: string | null; lists: RemoteLists; converted: RemoteSettings };

export type ListsAnswer = "remote" | "tmb";

/** Every repo with no label list whose remote's lists are kept. */
export function listsReads(store: Store, projectDir: string, settings: Settings): ListsRead[] {
  return reposWithNoLabels(settings).flatMap((repo) => {
    const kept = keptListsOf(store, projectDir, settings, repo);
    return kept === null ? [] : [{ repo, lists: kept.lists, converted: settingsFromRemoteLists(kept.lists) }];
  });
}

/** The repos the lists question covers: one with tmb's own labels follows them whatever is picked. */
export const askedReads = (reads: readonly ListsRead[]): ListsRead[] => reads.filter((read) => read.converted.kind !== "tmb");

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

function holds({ labels, types, fields }: RemoteLists): string {
  return [counted(labels.length, "label"), ...(types?.length ? [counted(types.length, "type")] : []), ...(fields?.length ? [counted(fields.length, "field")] : [])].join(", ");
}

/** The most groups, or names in one, the card gives. */
const SHOWN = 4;
const first = (names: readonly string[]): string => `${names.slice(0, SHOWN).join(", ")}${names.length > SHOWN ? ` and ${names.length - SHOWN} more` : ""}`;

/** One line for each set of repos that hold the same lists, then one for the labels counted as tmb's triage mark. */
function found(reads: readonly ListsRead[]): string[] {
  const groups: ListsRead[][] = [];
  for (const read of reads) {
    const same = groups.find(([first]) => Bun.deepEquals(first!.converted, read.converted));
    if (same === undefined) groups.push([read]);
    else same.push(read);
  }
  const shown = groups.slice(0, SHOWN);
  const lines = shown.map((group) => `${first(group.map((read) => read.repo ?? "this repo"))}: ${holds(group[0]!.lists)}`);
  const rest = reads.length - shown.flat().length;
  if (rest > 0) lines.push(`${counted(rest, "more repo")} with other lists`);
  const triage = [...new Set(reads.flatMap((read) => Object.keys(read.converted.labels.mapping ?? {})))];
  if (triage.length > 0) lines.push(`${first(triage)} ${triage.length === 1 ? "counts" : "count"} as tmb's ${TRIAGE_LABEL}`);
  return lines;
}

/** The question for the repos `reads` covers, or null when it covers none. */
export function listsQuestion(reads: readonly ListsRead[]): Question | null {
  const asked = askedReads(reads);
  if (asked.length === 0) return null;
  const own = asked.some((read) => read.converted.kind === "own");
  const stockBeside = own && asked.some((read) => read.converted.kind === "stock");
  const recommended = (reason: string) => ({ recommended: true as const, reason });
  return {
    id: onboardQuestionId("lists"),
    topic: "Lists",
    leadIn: "",
    question: "Which issue lists should tmb use? Nothing on GitHub changes.",
    kind: "pick_one",
    options: inOrder([
      {
        value: "remote",
        label: "The lists on GitHub",
        detail: stockBeside ? "Own lists are kept, stock repos take tmb's" : own ? "Your own lists, as they are" : "GitHub's stock lists, as they are",
        ...(own ? recommended("the project already works with them") : {}),
      },
      {
        value: "tmb",
        label: "tmb's own lists",
        detail: "tmb's default labels, on this machine alone",
        ...(own ? {} : recommended("the lists on GitHub are only the stock ones")),
      },
    ]),
    found: found(asked),
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

/** The lists one repo is given: `labels` always, `types` and `fields` only where none is set yet. */
export type ListsGiven = { repo: string | null; labels: RemoteSettings["labels"] | FromRemote; types?: FromRemote; fields?: FromRemote };

/** What a repo follows of its remote's lists: a list that was not read, or holds nothing, is left unset. */
export function remoteListsOf(settings: Settings, { repo, converted }: ListsRead): ListsGiven {
  const { types, fields } = converted;
  return {
    repo,
    labels: FROM_REMOTE,
    ...(types !== null && Object.keys(types).length > 0 && typesOf(settings, repo) === null ? { types: FROM_REMOTE } : {}),
    ...(fields !== null && Object.keys(fields).length > 0 && fieldsOf(settings, repo) === null ? { fields: FROM_REMOTE } : {}),
  };
}

/**
 * What the answer gives each repo the question covers. Beside a repo with its own lists, one with
 * the stock ones keeps tmb's defaults whatever is picked, so it is given them.
 */
export function listsGiven(settings: Settings, reads: readonly ListsRead[], answer: ListsAnswer): ListsGiven[] {
  const asked = askedReads(reads);
  const own = asked.some((read) => read.converted.kind === "own");
  return asked.map((read) =>
    answer === "remote" && (!own || read.converted.kind === "own") ? remoteListsOf(settings, read) : { repo: read.repo, labels: structuredClone(DEFAULT_LABEL_LIST) },
  );
}

/** The lists setup sets for every repo read, with no question: the ones its question recommends, and its remote's for a repo that holds tmb's own. */
export function recommendedLists(settings: Settings, reads: readonly ListsRead[]): ListsGiven[] {
  const asked = askedReads(reads);
  const answer = listsQuestion(reads)?.options.find((option) => option.recommended)?.value as ListsAnswer | undefined;
  return [...reads.filter((read) => !asked.includes(read)).map((read) => remoteListsOf(settings, read)), ...(answer === undefined ? [] : listsGiven(settings, reads, answer))];
}
