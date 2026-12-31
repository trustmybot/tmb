import path from "node:path";
import { botobVersionOf } from "./botob-release.ts";
import { readJson, writeJson } from "./update-state.ts";

export const BOTOB_RELEASES_DIR = "botob-releases";

export function botobStateRoot(stateDir: string): string {
  return path.join(stateDir, BOTOB_RELEASES_DIR);
}

type BotobSelection = {
  version: string;
  newestWhenChosen?: string;
};

const selectionFile = (stateRoot: string) => path.join(stateRoot, `selection-${process.arch}.json`);

const isVersion = (value: unknown): value is string =>
  typeof value === "string" && botobVersionOf(value) === value;

export function readBotobSelection(stateRoot: string): BotobSelection | null {
  const value = readJson<BotobSelection>(selectionFile(stateRoot));
  if (!value || !isVersion(value.version)) return null;
  if (value.newestWhenChosen !== undefined && !isVersion(value.newestWhenChosen)) return null;
  return value;
}

export function writeBotobSelection(stateRoot: string, selection: BotobSelection): void {
  writeJson(selectionFile(stateRoot), selection);
}

export const BOTOB_ACTIVATES = "TMB activates it automatically in projects with BoToB enabled.";

export function botobSelectionLine(selection: BotobSelection): string {
  if (selection.newestWhenChosen === undefined) {
    return `BoToB ${selection.version} is the selected managed build. ${BOTOB_ACTIVATES}`;
  }
  return `BoToB ${selection.version} was chosen by name. It stays selected until a release newer than ${selection.newestWhenChosen} is available or you run \`tmb-dev botob install\`.`;
}
