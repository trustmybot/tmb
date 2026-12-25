// A role's model as one text, written and read here alone: what a settings line and a model
// question show, and what a user types.
import { type RoleModel, SESSION_MODEL } from "./setting-types.ts";
import { SettingError, validateServerUrl } from "./setting-validation.ts";

/** The separator between a model, with its effort when it has one, and its local server. */
const SERVER_SEPARATOR = " at ";
/** How a user types a local model, its effort optional. */
export const LOCAL_MODEL_FORM = `<model>, <effort> effort${SERVER_SEPARATOR}<server>`;
/** The local form without an effort and with one, as a refusal names both. */
const LOCAL_MODEL_FORMS = `<model>${SERVER_SEPARATOR}<server> or ${LOCAL_MODEL_FORM}`;
const HTTP_SCHEME = /^https?:\/\//i;
/** A hosted effort's name: a word, so a model's name that holds a colon followed by a number is kept whole. */
const EFFORT_NAME = /^[A-Za-z][A-Za-z-]*$/;
/**
 * The effort part of a text that names a server, after the model's name. With no word before
 * `effort` it says that there is none, which a name that itself ends like an effort part needs.
 */
const EFFORT_PART = /,\s*(?:([^,\s][^,]*?)\s+)?effort$/i;

/**
 * A role's model as one text. With a local server: `<model> at <server>` or
 * `<model>, <effort> effort at <server>`, as a local model's tag may itself be an effort word, such as
 * `phi3:medium`. With none: `<model>` or `<model>:<effort>`.
 */
export function roleModelText({ model, effort, server }: RoleModel): string {
  if (server === undefined) return effort === undefined ? model : `${model}:${effort}`;
  const effortPart = effort !== undefined ? `, ${effort} effort` : EFFORT_PART.test(model) ? ", effort" : "";
  return `${model}${effortPart}${SERVER_SEPARATOR}${server}`;
}

/** Reads the part of a text before its server: all of it is the model's name but the effort part at its end. */
function parseLocalModel(base: string, server: string, text: string): RoleModel {
  const part = EFFORT_PART.exec(base);
  const model = (part === null ? base : base.slice(0, part.index)).trim();
  const effort = part?.[1];
  if (model === "") throw new SettingError(`a model on a server is given as ${LOCAL_MODEL_FORMS}, got ${JSON.stringify(text)}`);
  if (model.toLowerCase() === SESSION_MODEL) throw new SettingError(`${SESSION_MODEL} takes no server: the role runs on the session's own, got ${JSON.stringify(text)}`);
  return effort === undefined ? { model, server } : { model, effort, server };
}

/** The refusal of a text that is no model: it names the local form too when the text names a server, with or without its scheme. */
function noModel(text: string): SettingError {
  const local = text.includes(SERVER_SEPARATOR) ? `, and one on a server as ${LOCAL_MODEL_FORMS}` : "";
  return new SettingError(`a model is given as <model> or <model>:<effort>${local}, got ${JSON.stringify(text)}`);
}

/**
 * Reads the text `roleModelText` writes, or a user types, as a pair, or the session word as the
 * session's pair. Names are kept as typed; with no server, a model whose part after the last colon is
 * no word keeps that colon. Throws SettingError for an empty model or effort, an invalid server
 * address, or an effort or server on the session.
 */
export function parseRoleModel(text: string): RoleModel {
  const base = text.trim();
  const sep = base.lastIndexOf(SERVER_SEPARATOR);
  const after = sep === -1 ? "" : base.slice(sep + SERVER_SEPARATOR.length).trim();
  if (HTTP_SCHEME.test(after)) return parseLocalModel(base.slice(0, sep).trim(), validateServerUrl(`the server in ${LOCAL_MODEL_FORMS}`, after), text);
  if (base.toLowerCase() === SESSION_MODEL) return { model: SESSION_MODEL };
  const at = base.lastIndexOf(":");
  const effort = at === -1 ? "" : base.slice(at + 1).trim();
  if (at !== -1 && (effort === "" || EFFORT_NAME.test(effort) || base.slice(0, at).trim().toLowerCase() === SESSION_MODEL)) {
    const model = base.slice(0, at).trim();
    if (model === "" || effort === "") throw noModel(text);
    if (model.toLowerCase() === SESSION_MODEL) throw new SettingError(`${SESSION_MODEL} takes no effort: the role runs on the session's own, got ${JSON.stringify(text)}`);
    return { model, effort };
  }
  if (base === "") throw noModel(text);
  return { model: base };
}
