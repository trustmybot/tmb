// What was read of a repo's remote, turned into `labels`, `types` and `fields` as the settings hold
// them, and which kind of repo it is. Pure: the syncer reads (src/syncer/lists.ts).
import { TRIAGE_LABEL } from "./label-check.ts";
import { DEFAULT_LABEL_LIST } from "./label-list.ts";
import type { IssueFields, IssueTypes, LabelGroup, LabelList } from "./setting-types.ts";
import { labelGroupOf, validateSetting } from "./setting-validation.ts";

/** One repo's lists as its remote gave them. Null is what could not be read, never an empty list. */
export type RemoteLists = {
  /** Each with its color and the remote's lasting id for it, left out in a read kept from before they were read. */
  labels: { name: string; description: string | null; color?: string; id?: string }[];
  /** The enabled issue types; a color is the remote's word for it. */
  types: { name: string; description: string | null; color?: string }[] | null;
  /** The issue fields; a single-select field's options, any other kind's none. */
  fields: { name: string; options: string[] }[] | null;
  openMilestone: boolean | null;
  /** The login the read was signed in as, and whether it belongs to the repo's project; left out when the remote did not say. */
  viewer?: { login: string; belongs: boolean };
};

/** A read of one repo's lists: the lists, or why they could not be read. */
export type RemoteListsReader = (repoDir: string, issueRemote: string | null, stop: AbortSignal) => Promise<{ ok: true; lists: RemoteLists } | { ok: false; why: string }>;

/** `tmb`: a label of tmb's default list; `own`: a label or type beyond the stock ones; `stock`: neither. */
export type RepoKind = "tmb" | "own" | "stock";

export type RemoteSettings = { kind: RepoKind; labels: LabelList; types: IssueTypes | null; fields: IssueFields | null };

/** GitHub's nine default labels, then those Dependabot makes: `dependencies` and its ecosystems' names. Lower case. */
const STOCK_LABELS: ReadonlySet<string> = new Set([
  "bug", "documentation", "duplicate", "enhancement", "good first issue", "help wanted", "invalid", "question", "wontfix",
  "dependencies", ".net", "bun", "dart", "devcontainers", "docker", "elixir", "elm", "github_actions", "go", "java", "javascript", "php", "python", "ruby", "rust", "submodules", "swift", "terraform",
]);
const STOCK_TYPES: ReadonlySet<string> = new Set(["task", "bug", "feature"]);
const TMB_LABELS: ReadonlySet<string> = new Set(Object.values(DEFAULT_LABEL_LIST.groups).flatMap((group) => Object.keys(group.labels)));

/** Whether a label's name clearly means "needs triage"; `status/triage` itself is the list's own. */
function meansTriage(name: string): boolean {
  if (name === TRIAGE_LABEL) return false;
  const words = name.toLowerCase().replace(/[\s_\-:/]+/g, " ").trim();
  return /^(status )?(untriaged|triage( needed)?|(needs|awaiting|pending) triage)$/.test(words);
}

/** A description, or the name itself where there is none. */
const described = (name: string, description: string | null): string => (description === null || description.trim() === "" ? name : description);

function kindOf(read: RemoteLists): RepoKind {
  const labels = read.labels.map((label) => label.name.toLowerCase());
  if (labels.some((name) => TMB_LABELS.has(name))) return "tmb";
  const beyond = labels.some((name) => !STOCK_LABELS.has(name)) || (read.types ?? []).some((type) => !STOCK_TYPES.has(type.name.toLowerCase()));
  return beyond ? "own" : "stock";
}

/** A `<group>/<value>` label goes under its group, a triage label to the mapping, every other into `other`. */
function labelsFrom(read: RemoteLists): LabelList {
  const groups = new Map<string, [string, string][]>();
  const other: [string, string][] = [];
  const triage: [string, string][] = [];
  const into = (group: string, label: [string, string]) => groups.set(group, [...(groups.get(group) ?? []), label]);
  for (const { name, description } of read.labels) {
    if (meansTriage(name)) {
      triage.push([name, TRIAGE_LABEL]);
      continue;
    }
    const label: [string, string] = [name, described(name, description)];
    const group = labelGroupOf(name);
    if (group === null) other.push(label);
    else into(group, label);
  }
  if (triage.length > 0 && !read.labels.some((label) => label.name === TRIAGE_LABEL)) {
    into(labelGroupOf(TRIAGE_LABEL)!, [TRIAGE_LABEL, DEFAULT_LABEL_LIST.groups.status!.labels[TRIAGE_LABEL]!]);
  }
  // A group tmb's default list has too takes its limit.
  const limitOf = (name: string): number | undefined => (Object.hasOwn(DEFAULT_LABEL_LIST.groups, name) ? DEFAULT_LABEL_LIST.groups[name]!.at_most : undefined);
  const group = (name: string, labels: [string, string][]): LabelGroup => ({ ...(limitOf(name) === undefined ? {} : { at_most: limitOf(name)! }), labels: Object.fromEntries(labels) });
  const list: LabelList = { groups: Object.fromEntries([...groups].map(([name, labels]): [string, LabelGroup] => [name, group(name, labels)])) };
  if (other.length > 0) list.other = Object.fromEntries(other);
  if (triage.length > 0) list.mapping = Object.fromEntries(triage);
  return list;
}

/** The settings a repo's remote lists make, each one checked by the rules a write is checked by. */
export function settingsFromRemoteLists(read: RemoteLists): RemoteSettings {
  const types = read.types === null ? null : Object.fromEntries(read.types.map(({ name, description }) => [name, described(name, description)]));
  const fields = read.fields === null ? null : Object.fromEntries(read.fields.map(({ name, options }) => [name, options]));
  return {
    kind: kindOf(read),
    labels: validateSetting("labels", labelsFrom(read)) as LabelList,
    types: types === null ? null : (validateSetting("types", types) as IssueTypes),
    fields: fields === null ? null : (validateSetting("fields", fields) as IssueFields),
  };
}
