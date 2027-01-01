// The cap on each tool's answer (trustmybot/tmb#420): an answer over it reaches the agent cut at an
// item or line boundary, with a note that says what was left out and how to get the rest.

/** The most characters (JavaScript string length) a tool's answer may hold, its note included. */
export const TOOL_ANSWER_CAP = 20_000;

/** The field a cut JSON object answer carries its note in. */
export const ANSWER_CUT_FIELD = "answer_cut";

/** Input fields that let an agent page through a tool's answer or ask for fewer items. */
const PAGING_FIELDS = ["offset", "limit", "k"] as const;

/** The top-level lists of issue_get an answer over the cap loses first, in this order, so they never push out the issue's own comments. */
const CUT_FIRST_FIELDS = ["pullRequestCommits", "pullRequestComments", "pullRequestReviews", "pullRequests"] as const;

/** The lists of change_trace that hold what rests on a decision, which an answer over the cap loses last, and the list it loses first. */
const AFFECTED_FIELD = "affected";
const CONFIRMED_LISTS = ["openWork", "merged", "followUps"] as const;
const POSSIBLE_LIST = [AFFECTED_FIELD, "possible"] as const;
/** The most characters left of a long text of that answer, and what stands in place of the rest. */
const FIRST_LINE_MAX = 200;
const TEXT_CUT = " (cut: issue_get has the rest)";
/** The room kept for the sentence that counts the confirmed entries left out. */
const CONFIRMED_ADVICE_ROOM = 120;

/** The per-task lists of feature_brief, the longest cut first, so they never push out its review state and next step. */
const BRIEF_TASK_LISTS = [["review", "tasks"], ["groups"]] as const;

/** The lists of feature_brief that its `from` reads on in, in the order it numbers their entries, and the input field itself. */
const BRIEF_ENTRY_LISTS = [["checklist"], ["panel", "notes"]] as const;
const BRIEF_FROM_FIELD = "from";
/** The fields that tell feature_brief's brief from any other answer: another tool may take a `from` of its own. */
const BRIEF_MARKS = ["checklist", "reviewRange"] as const;
/** Whether the agent an answer goes to can call a tool. */
type HasTool = (tool: string) => boolean;
const HAS_EVERY_TOOL: HasTool = () => true;

const TASK_READS = ["task_brief", "task_history"] as const;
/** How to read a task that a cut brief leaves out, with the tools the agent has; empty when it has none that reads one. */
function tasksAdvice(hasTool: HasTool): string {
  const reads = TASK_READS.filter(hasTool);
  if (reads.length === 0) return "";
  const read = `${reads.join(" and ")} ${reads.length === 1 ? "reads" : "read"}`;
  return hasTool("task_list") ? ` task_list gives the id of each task left out, and ${read} one by its id.` : ` ${read} a task left out by its id.`;
}
/** The room kept for that sentence and the one that names the `from` to call. */
const BRIEF_ADVICE_ROOM = 200 + tasksAdvice(HAS_EVERY_TOOL).length;

type Json = null | boolean | number | string | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };
type Step = string | number;

/** The answer fields a paged handler writes for the next page: its offset, and its hint that more are left. */
const NEXT_OFFSET_FIELD = "nextOffset";
const MORE_FIELD = "more";

/** The answer fields that mark a page: a tool that takes an offset writes at least one on each page it answers. */
const PAGE_MARKS = ["total", "offset", MORE_FIELD] as const;

/**
 * The answer as the agent receives it: unchanged at or under the cap, else cut to fit it with a note.
 * `inputFields` are the tool's input field names, so the note can point at its paging or limit field;
 * `input` is the call's input, so a cut page's next offset follows from the offset it was asked at;
 * `hasTool` keeps the note from naming a tool the agent cannot call.
 */
export function capAnswer(
  text: string,
  inputFields: readonly string[] = [],
  cap: number = TOOL_ANSWER_CAP,
  input: Readonly<Record<string, unknown>> = {},
  hasTool: HasTool = HAS_EVERY_TOOL,
): string {
  if (text.length <= cap) return text;
  let root: Json;
  try {
    root = JSON.parse(text) as Json;
  } catch {
    return cutPlainText(text, inputFields, cap);
  }
  if (isBrief(root)) return cutBrief(root, text, inputFields, cap, input, hasTool);
  return confirmedCount(root) === null ? cutAnswer(root, text, inputFields, cap, input) : cutAffected(root, text, inputFields, cap);
}

/** How many entries change_trace confirms as resting on a decision; null for any other answer. */
function confirmedCount(root: Json): number | null {
  const lists = CONFIRMED_LISTS.map((field) => valueAt(root, [AFFECTED_FIELD, field]));
  return lists.every(Array.isArray) ? lists.reduce((count, list) => count + list.length, 0) : null;
}

/** Cuts a trace from a decision: first what only mentions it, then long texts, then the other lists, and what is confirmed last, with its count. */
function cutAffected(root: Json, text: string, inputFields: readonly string[], cap: number): string {
  const possible = cutArrays(root, inputFields, null, cap, (current) => {
    const items = valueAt(current, POSSIBLE_LIST);
    return Array.isArray(items) && items.length > 0 ? { path: [...POSSIBLE_LIST], items, expendable: true } : null;
  });
  if (typeof possible === "string") return possible;
  const texts = cutLongTexts(possible.emptied, cap, possible.left);
  if (typeof texts === "string") return texts;
  const isAffected = ([field]: readonly Step[]): boolean => field === AFFECTED_FIELD;
  const others = cutArrays(texts.emptied, inputFields, null, cap, (current) => {
    const largest = largestArray(current, (path) => !isAffected(path));
    return largest === null ? null : { ...largest, expendable: true };
  }, texts.left);
  if (typeof others === "string") return others;
  const room = cap - CONFIRMED_ADVICE_ROOM;
  const confirmed = cutArrays(others.emptied, inputFields, null, room, (current) => {
    const largest = largestArray(current, (path) => path.length === 2 && isAffected(path));
    return largest === null ? null : { ...largest, expendable: true };
  }, others.left);
  if (typeof confirmed !== "string") return cutPlainText(text, inputFields, cap);
  const answer = JSON.parse(confirmed) as JsonObject;
  const all = confirmedCount(root)!;
  const note = String(answer[ANSWER_CUT_FIELD]).replace(header(room), header(cap));
  return JSON.stringify({ ...answer, [ANSWER_CUT_FIELD]: `${note} Left out in all: ${all - confirmedCount(answer)!} of ${all} entries confirmed as resting on the decision.` });
}

/** The long texts of a trace, as groups to cut in turn: each other decision and note, newest first, then each parent's body. */
function longTexts(root: Json): { of: string; paths: Step[][] }[] {
  const listAt = (path: readonly string[]): Json[] => {
    const list = valueAt(root, path);
    return Array.isArray(list) ? list : [];
  };
  const start = valueAt(root, ["start", "id"]);
  return [
    { of: "decisions and notes", paths: listAt(["decisions"]).flatMap((entry, index) => (valueAt(entry, ["id"]) === start ? [] : [["decisions", index, "text"]])) },
    {
      of: "parents",
      paths: listAt(["goal"]).flatMap((goal, index) => {
        const parents = valueAt(goal, ["parents"]);
        return Array.isArray(parents) ? parents.map((_, at): Step[] => ["goal", index, "parents", at, "body"]) : [];
      }),
    },
  ];
}

/** The text's first line with the word that the rest is elsewhere; the text itself when that is no shorter. */
function firstLineOf(text: string): string {
  const [line] = text.split("\n", 1) as [string];
  const cut = `${line.slice(0, safeEnd(line, Math.min(line.length, FIRST_LINE_MAX)))}${TEXT_CUT}`;
  return cut.length < text.length ? cut : text;
}

/** Cuts long texts to their first line, the last of each group first, until the answer fits; when it never does, returns it with all of them cut. */
function cutLongTexts(root: Json, cap: number, before: readonly string[]): string | { emptied: Json; left: string[] } {
  let current = root;
  const left = [...before];
  for (const { of, paths } of longTexts(root)) {
    const textAt = (path: readonly Step[]): string => String(path.reduce<Json>((value, step) => (value as JsonObject)[step]!, root));
    const long = paths.filter((path) => firstLineOf(textAt(path)) !== textAt(path));
    if (long.length === 0) continue;
    const cutFrom = (whole: number): Json => long.slice(whole).reduce((answer, path) => replaceAt(answer, path, firstLineOf(textAt(path))), current);
    const leftOut = (whole: number): string => `all but the first line of ${long.length - whole} texts of ${of}`;
    const attempt = (whole: number): string => render(cutFrom(whole), [], cutFrom(whole), `${header(cap)} left out ${[...left, leftOut(whole)].join(", and ")}. issue_get on the issue of each has the rest.`);
    const whole = largestFitting(long.length - 1, (count) => attempt(count).length <= cap);
    if (whole >= 0) return attempt(whole);
    left.push(leftOut(0));
    current = cutFrom(0);
  }
  return { emptied: current, left };
}

function isBrief(root: Json): root is JsonObject {
  return root !== null && typeof root === "object" && !Array.isArray(root) && BRIEF_MARKS.every((field) => field in root);
}

/** Drop optional impact before trimming task lists. Tell the reader which data was left out and how to continue. */
function cutBrief(root: JsonObject, text: string, inputFields: readonly string[], cap: number, input: Readonly<Record<string, unknown>>, hasTool: HasTool): string {
  let impactOmitted = 0;
  if (Array.isArray(root.groups)) {
    const groups = root.groups.map((group) => {
      if (group === null || typeof group !== "object" || Array.isArray(group) || !("impactEvidence" in group)) return group;
      const { impactEvidence: _, ...rest } = group;
      impactOmitted++;
      return rest;
    });
    if (impactOmitted > 0) {
      root = { ...root, groups };
      text = JSON.stringify(root);
    }
  }
  const impactNotice = impactOmitted === 0 ? "" : ` Left out optional impact evidence for ${impactOmitted} ${impactOmitted === 1 ? "task" : "tasks"}.`;
  if (impactNotice !== "") {
    const withoutImpact = JSON.stringify({ ...root, [ANSWER_CUT_FIELD]: impactNotice.trimStart() });
    if (withoutImpact.length <= cap) return withoutImpact;
  }

  const entriesOf = (answer: Json): string[][] => BRIEF_ENTRY_LISTS.map((path) => valueAt(answer, path)).map((list) => (Array.isArray(list) ? list.map((entry) => JSON.stringify(entry)) : []));
  const cut = cutAnswer(root, text, inputFields, cap - BRIEF_ADVICE_ROOM - impactNotice.length, input);
  let answer: JsonObject;
  try {
    answer = JSON.parse(cut) as JsonObject;
  } catch {
    return cut + impactNotice;
  }
  const kept = entriesOf(answer);
  const whole = entriesOf(root).flatMap((list, index) => list.map((entry, at) => kept[index]![at] === entry));
  const first = whole.indexOf(false);
  const tasksCut = BRIEF_TASK_LISTS.some((path) => JSON.stringify(valueAt(answer, path)) !== JSON.stringify(valueAt(root, path)));
  if (first < 0 && !tasksCut && impactNotice === "") return cut;
  const note = String(answer[ANSWER_CUT_FIELD]);
  const cutNotice = first < 0 && !tasksCut ? note : note.replace(/ Narrow the query.*$/su, "");
  const readOn = first < 0 ? "" : ` Call feature_brief with feature and ${BRIEF_FROM_FIELD} ${first + 1} to read on in the checklist and then panel.notes.`;
  return JSON.stringify({ ...answer, [ANSWER_CUT_FIELD]: `${cutNotice}${impactNotice}${readOn}${tasksCut ? tasksAdvice(hasTool) : ""}` });
}

/** The answer over the cap, cut to fit it with a note. */
function cutAnswer(root: Json, text: string, inputFields: readonly string[], cap: number, input: Readonly<Record<string, unknown>>): string {
  const adviceFields = inputFields.includes("offset") && !isPage(root) ? inputFields.filter((field) => !isPagingField(field)) : inputFields;
  const pageOffset = adviceFields.includes("offset") ? (typeof input.offset === "number" ? input.offset : 0) : null;
  const arrays = cutArrays(root, adviceFields, pageOffset, cap);
  if (typeof arrays === "string") return arrays;
  // The string is cut in the whole answer first, which keeps the small arrays; only then in the emptied one.
  return cutString(root, adviceFields, cap) ?? cutString(arrays.emptied, adviceFields, cap, arrays.left) ?? cutPlainText(text, adviceFields, cap);
}

/**
 * Whether the answer of a tool that takes an offset is a page. An object with no page mark, such as
 * one row read by name, is not: the tool refuses an offset there, so its note must not suggest one.
 */
function isPage(root: Json): boolean {
  return root === null || typeof root !== "object" || Array.isArray(root) || PAGE_MARKS.some((field) => field in root);
}

function isPagingField(field: string): boolean {
  return (PAGING_FIELDS as readonly string[]).includes(field);
}

/** How to read what was cut: the tool's paging or limit field when it has one, else `other`, which names the field that was cut. */
function restAdvice(inputFields: readonly string[], other = "Narrow the query to read the rest."): string {
  const paging = PAGING_FIELDS.filter((field) => inputFields.includes(field));
  if (paging.includes("offset")) return "Ask again with a higher offset to read the rest, or narrow the query.";
  if (paging.length > 0) return `Narrow the query, or lower ${paging[0]}, to read the rest.`;
  return other;
}

function listAdvice(path: readonly Step[]): string {
  return `Narrow the query, or ask about one entry of ${fieldName(path)} on its own, to read the rest.`;
}

function header(cap: number): string {
  return `Answer cut to fit ${cap.toLocaleString("en-US")} characters:`;
}

function fieldName(path: readonly Step[]): string {
  if (path.length === 0) return "the answer";
  const name = path.map((step, index) => (typeof step === "number" ? `[${step}]` : index === 0 ? step : `.${step}`)).join("");
  return `"${name}"`;
}

/** The answer with `value` at `path` and the note added: a field of an object answer, else a trailing line. */
function render(root: Json, path: readonly Step[], value: Json, note: string): string {
  const replaced = replaceAt(root, path, value);
  if (replaced !== null && typeof replaced === "object" && !Array.isArray(replaced)) {
    return JSON.stringify({ ...replaced, [ANSWER_CUT_FIELD]: note });
  }
  return `${JSON.stringify(replaced)}\n${note}`;
}

function replaceAt(root: Json, path: readonly Step[], value: Json): Json {
  if (path.length === 0) return value;
  const [step, ...rest] = path;
  if (Array.isArray(root)) {
    const copy = root.slice();
    copy[step as number] = replaceAt(root[step as number] as Json, rest, value);
    return copy;
  }
  const object = root as { [key: string]: Json };
  return { ...object, [step as string]: replaceAt(object[step as string] as Json, rest, value) };
}

/** The value at a path of field names; undefined when the answer has none. */
function valueAt(root: Json, path: readonly string[]): Json | undefined {
  let value: Json | undefined = root;
  for (const step of path) value = value !== null && typeof value === "object" && !Array.isArray(value) ? value[step] : undefined;
  return value;
}

/** Every value of the given kind in the answer, with its path. */
function* walk(value: Json, path: Step[] = []): Generator<{ path: Step[]; value: Json }> {
  yield { path, value };
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) yield* walk(value[index] as Json, [...path, index]);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) yield* walk(child, [...path, key]);
  }
}

/** The largest count in [0, high] for which `fits` holds, given it holds for every smaller count; -1 when none. */
function largestFitting(high: number, fits: (count: number) => boolean): number {
  let low = 0;
  let best = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (fits(middle)) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

/** True when the array at `path` is the answer's page: the answer itself, or a top-level field of an object answer. */
function isPageList(root: Json, path: readonly Step[]): boolean {
  return path.length === 0 || (path.length === 1 && root !== null && typeof root === "object" && !Array.isArray(root));
}

/**
 * The object answer's paging fields corrected for a page that now ends at `next`: nextOffset is set,
 * a boolean more becomes true, a number more becomes the count left of a total, and a string more
 * names the new offset and, with a total, the count left.
 */
function correctPaging(root: Json, next: number): Json {
  if (root === null || typeof root !== "object" || Array.isArray(root)) return root;
  const corrected: { [key: string]: Json } = { ...root, [NEXT_OFFSET_FIELD]: next };
  const more = root[MORE_FIELD];
  const total = root.total;
  if (typeof more === "boolean") corrected[MORE_FIELD] = true;
  if (typeof more === "number" && typeof total === "number") corrected[MORE_FIELD] = Math.max(0, total - next);
  if (typeof more === "string") {
    const counted = typeof total === "number" ? more.replace(/^\d+(?= more\b)/, String(total - next)) : more;
    corrected[MORE_FIELD] = counted.replace(/\boffset \d+/g, `offset ${next}`);
  }
  return corrected;
}

/** An array to cut; `expendable` when it is one to lose before the rest, so it may be emptied rather than cut inside its first item. */
type Found = { path: Step[]; items: Json[]; expendable?: true };

/** The next array to cut: one of CUT_FIRST_FIELDS while any holds items, then feature_brief's per-task lists, else the largest; null when none. */
function nextArray(root: Json): Found | null {
  if (root !== null && typeof root === "object" && !Array.isArray(root)) {
    for (const field of CUT_FIRST_FIELDS) {
      const items = root[field];
      if (Array.isArray(items) && items.length > 0) return { path: [field], items, expendable: true };
    }
    const lists = BRIEF_TASK_LISTS.map((path) => ({ path: [...path], items: valueAt(root, path) }));
    // Another tool may have a list named groups: only a brief has both.
    if (lists.every(({ items }) => Array.isArray(items))) {
      const filled = (lists as Found[]).filter(({ items }) => items.length > 0);
      const [longest] = filled.sort((a, b) => JSON.stringify(b.items).length - JSON.stringify(a.items).length);
      if (longest !== undefined) return { ...longest, expendable: true };
    }
  }
  return largestArray(root);
}

/** The non-empty array with the longest JSON among those `counts` takes, with its path; the first in walk order on a tie, null when none. */
function largestArray(root: Json, counts: (path: readonly Step[]) => boolean = () => true): Found | null {
  let largest: { path: Step[]; items: Json[]; size: number } | null = null;
  for (const { path, value } of walk(root)) {
    if (!Array.isArray(value) || value.length === 0 || !counts(path)) continue;
    const size = JSON.stringify(value).length;
    if (largest === null || size > largest.size) largest = { path, items: value, size };
  }
  return largest;
}

/**
 * Drops items from the end of the answer's next array to cut until it fits, and when emptying it is not
 * enough, from the one after it too. When no cut of the arrays fits, returns the answer with them
 * emptied and what was left out of each. An array that would be emptied because its first item alone
 * passes the cap keeps that item, cut inside, when that fits. `next` picks each array, and `before` names what is cut already. A paged answer has only its largest array cut, so its next
 * offset stays true.
 */
function cutArrays(root: Json, inputFields: readonly string[], pageOffset: number | null, cap: number, next: (root: Json) => Found | null = nextArray, before: readonly string[] = []): string | { emptied: Json; left: string[] } {
  let current = root;
  const left = [...before];
  for (let found = next(current); found !== null; found = next(current)) {
    const { path, items, expendable } = found;
    const paged = pageOffset !== null && isPageList(root, path);
    const leftOut = (kept: number): string => `the last ${items.length - kept} of ${items.length} items of ${fieldName(path)}`;
    const attempt = (kept: number): string => {
      const nextOffset = paged ? pageOffset + kept : 0;
      const rest = paged ? `Ask again with offset ${nextOffset} to read the rest, or narrow the query.` : restAdvice(inputFields, listAdvice(path));
      const note = `${header(cap)} left out ${[...left, leftOut(kept)].join(", and ")}. ${rest}`;
      return render(paged ? correctPaging(current, nextOffset) : current, path, items.slice(0, kept), note);
    };
    const kept = largestFitting(items.length - 1, (count) => attempt(count).length <= cap);
    if (kept === 0 && !expendable) {
      const inside = cutListsInside(current, path, items, left, paged ? pageOffset : null, cap);
      if (inside !== null) return inside;
      const string = items.length === 1 && !paged ? cutString(current, inputFields, cap, left) : null;
      if (string !== null) return string;
    }
    if (kept === 0 && paged) {
      const first = cutFirstItem(current, path, items, pageOffset, cap);
      if (first !== null) return first;
    } else if (kept >= 0) return attempt(kept);
    if (pageOffset !== null) break;
    // Another field passes the cap too: the one item stays while a list inside it can still be emptied.
    const inner = items.length === 1 && !expendable ? largestArray(items[0] as Json) : null;
    const emptied = inner === null ? { path, items } : { path: [...path, 0, ...inner.path], items: inner.items };
    left.push(`the last ${emptied.items.length} of ${emptied.items.length} items of ${fieldName(emptied.path)}`);
    current = replaceAt(current, emptied.path, []);
  }
  return { emptied: current, left };
}

/**
 * The answer with only the first item of the array at `path`, its longest lists shortened from the end
 * to one common length, the largest that fits; null when none fits. `left` names the arrays already
 * cut; on a page, `pageOffset` is the offset it was asked at.
 */
function cutListsInside(root: Json, path: readonly Step[], items: Json[], left: readonly string[], pageOffset: number | null, cap: number): string | null {
  const next = (pageOffset ?? 0) + 1;
  const page = pageOffset === null ? root : correctPaging(root, next);
  const attempt = (size: number): string | null => {
    const cuts: ListCut[] = [];
    const first = shortenLists(items[0] as Json, size, [...path, 0], cuts);
    const [cut] = cuts;
    if (cut === undefined) return null;
    const outer = items.length > 1 ? [{ path, kept: 1, total: items.length }] : [];
    const parts = [...outer, ...cuts].map(({ path: list, kept, total }) => `the last ${total - kept} of ${total} items of ${fieldName(list)}`);
    const rest = pageOffset === null ? listAdvice(cut.path) : `To read what was cut, ask about one entry of ${fieldName(cut.path)} on its own; ask again with offset ${next} to read the next items.`;
    return render(page, path, [first], `${header(cap)} left out ${[...left, ...parts].join(", and ")}. ${rest}`);
  };
  const size = largestFitting(cap, (candidate) => (attempt(candidate)?.length ?? Infinity) <= cap);
  return size < 0 ? null : attempt(size);
}

type ListCut = { path: readonly Step[]; kept: number; total: number };

/**
 * `value` with each list whose JSON is longer than `size` shortened from its end, and each cut added to
 * `cuts`. A list whose first item is itself too long keeps that item when a list inside it can be shortened.
 */
function shortenLists(value: Json, size: number, path: readonly Step[], cuts: ListCut[]): Json {
  if (value === null || typeof value !== "object") return value;
  if (!Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, shortenLists(child, size, [...path, key], cuts)]));
  }
  let length = 1; // The brackets, less the comma the first item does not have.
  let kept = 0;
  for (; kept < value.length; kept++) {
    length += JSON.stringify(value[kept]).length + 1;
    if (length > size) break;
  }
  if (kept === value.length) return value;
  if (kept === 0) {
    const inner: ListCut[] = [];
    const first = shortenLists(value[0] as Json, size, [...path, 0], inner);
    if (inner.length > 0) {
      if (value.length > 1) cuts.push({ path, kept: 1, total: value.length });
      cuts.push(...inner);
      return [first];
    }
  }
  cuts.push({ path, kept, total: value.length });
  return value.slice(0, kept);
}

/**
 * A page whose first item alone passes the cap: that item is kept with its longest string cut, so the
 * next offset still moves past it and a pager never asks for the same page again. When even that cut
 * does not fit, the page is answered empty with the item skipped; null when not even that fits.
 */
function cutFirstItem(root: Json, path: readonly Step[], items: Json[], pageOffset: number, cap: number): string | null {
  const first = items[0] as Json;
  const longest = longestString(first);
  if (longest === null) return skipFirstItem(root, path, items, pageOffset, cap);
  const { text } = longest;
  const next = pageOffset + 1;
  const page = replaceAt(correctPaging(root, next), path, [first]);
  const stringPath = [...path, 0, ...longest.path];
  const leftItems = items.length - 1;
  const itemsCut = leftItems > 0 ? `left out the last ${leftItems} of ${items.length} items of ${fieldName(path)}, and ` : "";
  const attempt = (end: number): string => {
    const note = `${header(cap)} ${itemsCut}cut ${fieldName(stringPath)} after ${end} of ${text.length} characters, leaving out ${text.length - end} characters. Read the cut text by narrowing the query or by reading that item on its own; ask again with offset ${next} to read the next items.`;
    return render(page, stringPath, text.slice(0, end), note);
  };
  const end = cutPoint(text, (candidate) => attempt(candidate).length <= cap);
  return end < 0 ? skipFirstItem(root, path, items, pageOffset, cap) : attempt(end);
}

/** An empty page whose next offset moves past the first item, which passes the cap however it is cut; null when it does not fit. */
function skipFirstItem(root: Json, path: readonly Step[], items: Json[], pageOffset: number, cap: number): string | null {
  const next = pageOffset + 1;
  const note = `${header(cap)} left out the last ${items.length} of ${items.length} items of ${fieldName(path)}: the item at offset ${pageOffset} alone passes the cap. Read that item by narrowing the query or by reading it with its own tool; ask again with offset ${next} to read the next items.`;
  const answer = render(correctPaging(root, next), path, [], note);
  return answer.length <= cap ? answer : null;
}

/** Cuts the answer's longest string at a line boundary until it fits; null when no cut of it fits. `left` names the arrays already cut. */
function cutString(root: Json, inputFields: readonly string[], cap: number, left: readonly string[] = []): string | null {
  const longest = longestString(root);
  if (longest === null) return null;
  const { path, text } = longest;
  const howToRest = restAdvice(inputFields, `Narrow the query, or read ${fieldName(path)} on its own, to read the rest.`);
  const arraysCut = left.length > 0 ? `left out ${left.join(", and ")}, and ` : "";
  const attempt = (end: number): string => render(root, path, text.slice(0, end), `${header(cap)} ${arraysCut}${stringNote(text, end, path, howToRest)}`);
  const end = cutPoint(text, (candidate) => attempt(candidate).length <= cap);
  return end < 0 ? null : attempt(end);
}

/** The longest string in `value`, with its path from `value`; the first in walk order on a tie, null when none. */
function longestString(value: Json): { path: Step[]; text: string } | null {
  let longest: { path: Step[]; text: string } | null = null;
  for (const found of walk(value)) {
    if (typeof found.value === "string" && (longest === null || found.value.length > longest.text.length)) longest = { path: found.path, text: found.value };
  }
  return longest;
}

function stringNote(text: string, end: number, path: readonly Step[], howToRest: string): string {
  const total = lineCount(text);
  const left = total - lineCount(text.slice(0, end)) + (end > 0 && text[end - 1] !== "\n" ? 1 : 0);
  return `cut ${fieldName(path)} after ${end} of ${text.length} characters, leaving out ${left} of ${total} lines. ${howToRest}`;
}

/** A plain-text answer cut at a line boundary, with the note as its last line. */
function cutPlainText(text: string, inputFields: readonly string[], cap: number): string {
  const howToRest = restAdvice(inputFields);
  const attempt = (end: number): string => {
    const kept = text.slice(0, end);
    const left = lineCount(text) - lineCount(kept) + (end > 0 && text[end - 1] !== "\n" ? 1 : 0);
    const note = `${header(cap)} left out the last ${left} of ${lineCount(text)} lines (${text.length - end} characters). ${howToRest}`;
    return kept.endsWith("\n") || kept === "" ? `${kept}${note}` : `${kept}\n${note}`;
  };
  const end = cutPoint(text, (candidate) => attempt(candidate).length <= cap);
  return attempt(Math.max(end, 0));
}

function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

/**
 * The longest prefix length of `text` that fits: just after a line break when one fits, else at a
 * character (never inside a surrogate pair) when even the first line does not; -1 when nothing fits.
 */
function cutPoint(text: string, fits: (end: number) => boolean): number {
  const breaks: number[] = [];
  for (let index = text.indexOf("\n"); index >= 0; index = text.indexOf("\n", index + 1)) breaks.push(index + 1);
  const atLine = largestFitting(breaks.length - 1, (count) => fits(breaks[count] as number));
  if (atLine >= 0) return breaks[atLine] as number;
  const atCharacter = largestFitting(text.length, (end) => fits(safeEnd(text, end)));
  return atCharacter < 0 ? -1 : safeEnd(text, atCharacter);
}

function safeEnd(text: string, end: number): number {
  const code = text.charCodeAt(end - 1);
  return end > 0 && code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
}
