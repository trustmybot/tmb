// What one issue or pull request lacks of what its repo's `required` setting asks.
import { REQUIRED_KEYS, type RequiredInForce } from "../workspace/index.ts";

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

/** The names of what the item lacks, in GitHub's words and the setting's key order. Projects are never read. */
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
