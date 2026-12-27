// Where Codex's program is: the `codex` command, or the copy inside the ChatGPT desktop app, which a user with
// the app alone has.
import { existsSync } from "node:fs";
import path from "node:path";
import { homeFolder, type HostEnv } from "../common/index.ts";
import { HOST_COMMAND } from "./host.ts";

/** Codex's program inside the ChatGPT desktop app on macOS, from the folder that holds the app. */
export const APP_PROGRAM = path.join("ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", HOST_COMMAND);

/** The folders macOS keeps apps in, the machine's and the user's; none elsewhere. */
export function appFolders(env: HostEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  return platform === "darwin" ? ["/Applications", path.join(homeFolder(env), "Applications")] : [];
}

const commandOn = (searchPath: string): string | null => Bun.which(HOST_COMMAND, { PATH: searchPath });

/** What the user types to open Codex's command line: `codex` when it is on `searchPath` or nowhere, else the quoted path of the desktop app's copy, which opens the same one. */
export function typedCommand(searchPath: string, folders: readonly string[]): string {
  const program = commandOn(searchPath) === null ? codexProgram(searchPath, folders) : null;
  return program === null ? HOST_COMMAND : `'${program.replaceAll("'", `'\\''`)}'`;
}

/** The path of Codex's program: `codex` on `searchPath`, else the desktop app's copy in the first of `folders` that holds one; null with neither. */
export function codexProgram(searchPath: string, folders: readonly string[]): string | null {
  return commandOn(searchPath) ?? folders.map((folder) => path.join(folder, APP_PROGRAM)).find((file) => existsSync(file)) ?? null;
}
