// The norm settings (PAPER_REVIEW.md section 4): the claim registry's `norms` object, read into the
// values the norm layer checks the paper against. A setting left out is null, so the norms that need
// it are skipped; a malformed one, such as a bad regular expression, is a registry defect.
import { type Bibliography, readBibliography } from "./bibliography.ts";
import type { Defects } from "./findings.ts";

export const NORM_SETTINGS = ["venue.abstract_word_limit", "venue.anonymous", "venue.author_names", "hypotheses", "deviations", "internal_codes", "artifact_hosts", "release_tag_pattern", "factors", "bibliography", "analyses", "artifacts"] as const;
export type NormSetting = (typeof NORM_SETTINGS)[number];

export type Hypothesis = { id: string; label: string };
export type Deviation = { id: string; text: string; reason: string };
/** The study's design (PAPER_REVIEW.md section 10.1): a CSV file, its column naming a condition and its factor columns. */
export type Factors = { file: string; key: string; columns: string[] };
/** norms.artifacts (section 10.10): each artifact's words, declared access, and optional repo path and release tag. */
export const ARTIFACT_ACCESS = ["public", "on_request", "private", "embargoed"] as const;
export type ArtifactAccess = (typeof ARTIFACT_ACCESS)[number];
export type Artifact = { id: string; words: string[]; access: ArtifactAccess; path: string | null; release: string | null };
/** norms.analyses (section 10.5): the committed plan file, read relative to the paper. */
export type Analyses = { file: string };

/** Each setting's value, null when the registry leaves it out or gives it malformed; `invalid` names the malformed ones. */
export type NormSettings = {
  abstractWordLimit: number | null;
  anonymous: boolean | null;
  authorNames: string[] | null;
  hypotheses: Hypothesis[] | null;
  deviations: Deviation[] | null;
  internalCodes: string[] | null;
  artifactHosts: string[] | null;
  releaseTagPattern: string | null;
  factors: Factors | null;
  bibliography: Bibliography | null;
  /** The committed plan of analyses (section 10.5). */
  analyses: Analyses | null;
  /** The paper's artifacts and their declared access (section 10.10). */
  artifacts: Artifact[] | null;
  invalid: NormSetting[];
};

export function emptyNormSettings(): NormSettings {
  return { abstractWordLimit: null, anonymous: null, authorNames: null, hypotheses: null, deviations: null, internalCodes: null, artifactHosts: null, releaseTagPattern: null, factors: null, bibliography: null, analyses: null, artifacts: null, invalid: [] };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText);
}

function isRecordList<Field extends string>(value: unknown, fields: readonly Field[]): value is Record<Field, string>[] {
  return Array.isArray(value) && value.every((entry) => isObject(entry) && fields.every((field) => isText(entry[field])));
}

function artifactError(artifact: Record<string, unknown>): string | null {
  if (!Array.isArray(artifact.words) || artifact.words.length === 0 || !artifact.words.every(isText)) return `words must be a list of one or more phrases, got ${JSON.stringify(artifact.words)}`;
  if (!ARTIFACT_ACCESS.includes(artifact.access as ArtifactAccess)) return `access must be ${ARTIFACT_ACCESS.slice(0, -1).join(", ")} or ${ARTIFACT_ACCESS.at(-1)}, got ${JSON.stringify(artifact.access)}`;
  if (artifact.path !== undefined && !isText(artifact.path)) return `path must be a repo path, got ${JSON.stringify(artifact.path)}`;
  if (artifact.release !== undefined && !isText(artifact.release)) return `release must be a git tag, got ${JSON.stringify(artifact.release)}`;
  return null;
}

/** The registry's norms.artifacts read, or why it is malformed. */
export function readArtifacts(json: unknown): { ok: true; artifacts: Artifact[] } | { ok: false; reason: string } {
  if (!Array.isArray(json) || json.length === 0) return { ok: false, reason: `must be a list of artifacts, each with id, words and access, got ${JSON.stringify(json)}` };
  const artifacts: Artifact[] = [];
  for (const [position, artifact] of json.entries()) {
    if (!isObject(artifact) || !isText(artifact.id)) return { ok: false, reason: `artifacts[${position}] needs a non-empty text id` };
    if (artifacts.some((held) => held.id === artifact.id)) return { ok: false, reason: `the artifact id ${artifact.id} is given to more than one artifact` };
    const error = artifactError(artifact);
    if (error !== null) return { ok: false, reason: `the artifact ${artifact.id}: ${error}` };
    artifacts.push({
      id: artifact.id,
      words: [...(artifact.words as string[])],
      access: artifact.access as ArtifactAccess,
      path: isText(artifact.path) ? artifact.path.replace(/^\.\//, "").replace(/\/+$/, "") : null,
      release: isText(artifact.release) ? artifact.release : null,
    });
  }
  return { ok: true, artifacts };
}

/** Why norms.analyses is malformed, or null when it is an object naming the plan file. */
function analysesError(json: unknown): string | null {
  if (!isObject(json) || !isText(json.file)) return `must be an object with file, the committed plan (a CSV or JSON file listing each analysis by id), got ${JSON.stringify(json)}`;
  return null;
}

/** Why `pattern` is no valid regular expression, or null when it is one. */
export function patternError(pattern: string): string | null {
  try {
    new RegExp(pattern);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/** Reads the registry's `norms` object, adding a registry defect for each malformed setting. */
export function readNormSettings(json: unknown, defects: Defects): NormSettings {
  const settings = emptyNormSettings();
  if (json === undefined) return settings;
  const invalid = (setting: NormSetting, detail: string) => {
    settings.invalid.push(setting);
    defects.add("invalid_registry", `norms.${setting}`, `the norm setting ${setting} ${detail}`);
  };
  if (!isObject(json)) {
    defects.add("invalid_registry", "norms", `norms must be an object of norm settings, got ${JSON.stringify(json)}`);
    settings.invalid.push(...NORM_SETTINGS);
    return settings;
  }
  const venue = json.venue;
  if (venue !== undefined && !isObject(venue)) {
    for (const setting of ["venue.abstract_word_limit", "venue.anonymous", "venue.author_names"] as const) invalid(setting, `must sit in a venue object, got ${JSON.stringify(venue)}`);
  } else if (venue !== undefined) {
    const limit = venue.abstract_word_limit;
    if (limit !== undefined) {
      if (Number.isInteger(limit) && (limit as number) > 0) settings.abstractWordLimit = limit as number;
      else invalid("venue.abstract_word_limit", `must be a positive whole number of words, got ${JSON.stringify(limit)}`);
    }
    if (venue.anonymous !== undefined) {
      if (typeof venue.anonymous === "boolean") settings.anonymous = venue.anonymous;
      else invalid("venue.anonymous", `must be true or false, got ${JSON.stringify(venue.anonymous)}`);
    }
    if (venue.author_names !== undefined) {
      if (isTextList(venue.author_names)) settings.authorNames = venue.author_names;
      else invalid("venue.author_names", `must be a list of names, got ${JSON.stringify(venue.author_names)}`);
    }
  }
  if (json.hypotheses !== undefined) {
    if (isRecordList(json.hypotheses, ["id", "label"])) settings.hypotheses = json.hypotheses.map(({ id, label }) => ({ id, label }));
    else invalid("hypotheses", `must be a list of objects with a non-empty id and label, got ${JSON.stringify(json.hypotheses)}`);
  }
  if (json.deviations !== undefined) {
    if (isRecordList(json.deviations, ["id", "text", "reason"])) settings.deviations = json.deviations.map(({ id, text, reason }) => ({ id, text, reason }));
    else invalid("deviations", `must be a list of objects with a non-empty id, text and reason, got ${JSON.stringify(json.deviations)}`);
  }
  if (json.internal_codes !== undefined) {
    if (!isTextList(json.internal_codes)) invalid("internal_codes", `must be a list of regular expressions, got ${JSON.stringify(json.internal_codes)}`);
    else {
      const errors = json.internal_codes.map((pattern) => ({ pattern, error: patternError(pattern) })).filter((held) => held.error !== null);
      if (errors.length === 0) settings.internalCodes = json.internal_codes;
      else invalid("internal_codes", `holds a bad regular expression: ${errors.map(({ pattern, error }) => `${JSON.stringify(pattern)} (${error})`).join("; ")}`);
    }
  }
  if (json.artifact_hosts !== undefined) {
    if (isTextList(json.artifact_hosts)) settings.artifactHosts = json.artifact_hosts;
    else invalid("artifact_hosts", `must be a list of hosts, such as github.com/owner/repo, got ${JSON.stringify(json.artifact_hosts)}`);
  }
  const tag = json.release_tag_pattern;
  if (tag !== undefined) {
    const error = isText(tag) ? patternError(tag) : "it is not text";
    if (error === null) settings.releaseTagPattern = tag as string;
    else invalid("release_tag_pattern", `must be a regular expression, but ${JSON.stringify(tag)} is not: ${error}`);
  }
  if (json.factors !== undefined) {
    const error = factorsError(json.factors);
    if (error === null) {
      const { file, key, columns } = json.factors as Factors;
      settings.factors = { file, key, columns: [...columns] };
    } else invalid("factors", error);
  }
  if (json.bibliography !== undefined) {
    const read = readBibliography(json.bibliography);
    if (read.ok) settings.bibliography = read.bibliography;
    else invalid("bibliography", read.detail);
  }
  if (json.analyses !== undefined) {
    const error = analysesError(json.analyses);
    if (error === null) settings.analyses = { file: (json.analyses as Analyses).file };
    else invalid("analyses", error);
  }
  if (json.artifacts !== undefined) {
    const read = readArtifacts(json.artifacts);
    if (read.ok) settings.artifacts = read.artifacts;
    else invalid("artifacts", read.reason);
  }
  return settings;
}

function factorsError(factors: unknown): string | null {
  const shape = "must be an object with file (a CSV file), key (the column naming a condition) and columns (its factor columns)";
  if (!isObject(factors) || !isText(factors.file) || !isText(factors.key) || !isTextList(factors.columns) || factors.columns.length === 0) return `${shape}, got ${JSON.stringify(factors)}`;
  if (factors.file.toLowerCase().endsWith(".json")) return `names the JSON file ${factors.file}; the factors table is read from a CSV file`;
  if (factors.columns.includes(factors.key)) return `lists its key column ${factors.key} among its factor columns`;
  if (new Set(factors.columns).size !== factors.columns.length) return `lists a factor column more than once: ${factors.columns.join(", ")}`;
  return null;
}
