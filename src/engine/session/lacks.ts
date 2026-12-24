// What one issue or pull request lacks of what its repo's `required` setting asks.
import { AREA_GROUP, type LabelList, type RemoteLists, REQUIRED_KEYS, type RequiredInForce } from "../workspace/index.ts";

/**
 * What one item carries. Null is a value tmb has not read, cannot read, or the item cannot have: it
 * is never named as missing. `type`, `milestone`, `relationships` and `development` say whether it
 * has one.
 */
export type RequiredFacts = {
  assignees: readonly string[] | null;
  labels: readonly string[] | null;
  type: boolean | null;
  fields: Readonly<Record<string, string>> | null;
  milestone: boolean | null;
  relationships: boolean | null;
  development: boolean | null;
};

/** The names of what the item lacks, in GitHub's words and the setting's key order. `projects` is never checked. */
export function lacking(required: RequiredInForce, facts: RequiredFacts): string[] {
  return REQUIRED_KEYS.flatMap((key): string[] => {
    switch (key) {
      case "assignees":
        return required.assignees && facts.assignees?.length === 0 ? ["assignee"] : [];
      case "labels": {
        const { labels } = facts;
        if (!required.labels || labels === null) return [];
        if (required.labels === true) return labels.length === 0 ? ["label"] : [];
        const groups = labels.map((label) => label.toLowerCase());
        return required.labels.filter((group) => !groups.some((label) => label.startsWith(`${group.toLowerCase()}/`))).map((group) => `${group} label`);
      }
      case "fields": {
        if (!required.fields || facts.fields === null) return [];
        const held = Object.keys(facts.fields).map((name) => name.toLowerCase());
        if (required.fields === true) return held.length === 0 ? ["field"] : [];
        return required.fields.filter((name) => !held.includes(name.toLowerCase()));
      }
      case "projects":
        return [];
      case "relationships":
        return required.relationships && facts.relationships === false ? ["relationship"] : [];
      default:
        return required[key] && facts[key] === false ? [key] : [];
    }
  });
}

/**
 * `required` narrowed to what the repo has, as the last read of its remote says: nothing is asked
 * of an item that its repo cannot give it. With no read, or a part not read, the setting holds.
 * The area group is always asked, since its labels come from the code graph's areas.
 */
export function requiredHere(required: RequiredInForce, lists: RemoteLists | null, list: LabelList): RequiredInForce {
  if (lists === null) return required;
  const { types, fields, openMilestone } = lists;
  const next = { ...required };
  if (openMilestone === false) next.milestone = false;
  if (types?.length === 0) next.type = false;
  if (fields !== null && next.fields !== false) {
    const held = new Set(fields.map((field) => field.name.toLowerCase()));
    const kept = next.fields === true ? held.size > 0 : next.fields.filter((name) => held.has(name.toLowerCase()));
    next.fields = Array.isArray(kept) && kept.length === 0 ? false : kept;
  }
  if (Array.isArray(next.labels)) {
    const labelled = new Set([AREA_GROUP, ...Object.entries(list.groups).filter(([, group]) => Object.keys(group.labels).length > 0).map(([name]) => name.toLowerCase())]);
    const kept = next.labels.filter((group) => labelled.has(group.toLowerCase()));
    next.labels = kept.length === 0 ? false : kept;
  }
  return next;
}
