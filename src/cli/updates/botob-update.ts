import { mkdirSync } from "node:fs";
import path from "node:path";
import { takeLock } from "../../engine/index.ts";
import { stageBotobRelease, type BotobReleaseResult } from "./botob-release.ts";
import { BOTOB_ACTIVATES, botobSelectionLine, botobStateRoot, readBotobSelection, writeBotobSelection } from "./botob-selection.ts";
import { readJson, writeJson } from "./update-state.ts";
import type { Updater } from "./updater.ts";

export { BOTOB_RELEASES_DIR } from "./botob-selection.ts";
export const PLACE_BOTOB_VARIABLE = "TMB_PLACE_BOTOB";

type BotobUpdateContext = {
  compiled: boolean;
  env: NodeJS.ProcessEnv;
  ports: { platform: NodeJS.Platform };
  out: (text: string) => void;
  err: (text: string) => void;
};

type LastBotobUpdate = {
  status: "staged" | "held" | "problem";
  at: string;
  version?: string;
  reason?: string;
};

const lastBotobUpdateFile = (stateDir: string) => path.join(botobStateRoot(stateDir), "last-check.json");

export function lastBotobUpdate(stateDir: string): LastBotobUpdate | null {
  return readJson<LastBotobUpdate>(lastBotobUpdateFile(stateDir));
}

type UpdateOptions = {
  checkOnly?: boolean;
  quiet?: boolean;
  install?: { version: string | null };
};

export async function updateBotob(
  updater: Updater,
  context: BotobUpdateContext,
  { checkOnly = false, quiet = false, install }: UpdateOptions = {},
  stage: typeof stageBotobRelease = stageBotobRelease,
): Promise<number> {
  const { env, ports } = context;
  const refuse = (reason: string): number => {
    if (!quiet && install) context.err(reason);
    return 1;
  };
  if (env.TMB_NO_UPDATE === "1" || env.TMB_NO_BOTOB_INSTALL === "1") return refuse("Managed BoToB updates are disabled.");
  if (!context.compiled || !updater.active || updater.channel !== "dev" || ports.platform !== "darwin"
      || (process.arch !== "arm64" && process.arch !== "x64")) {
    return refuse("Managed BoToB installation requires an installed, updatable tmb-dev on macOS arm64 or x64.");
  }

  const stateRoot = botobStateRoot(updater.options.stateDir);
  let unlock: (() => void) | null = null;
  if (!checkOnly) {
    try {
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
      unlock = takeLock(path.join(stateRoot, "selection.lock"));
    } catch {
      if (!quiet) context.err("Could not write the managed BoToB state folder. Check its permissions.");
      return 1;
    }
    if (!unlock) {
      if (!quiet) context.err("Another process is updating managed BoToB. Try again when it finishes.");
      return 1;
    }
  }

  try {
    let selection = readBotobSelection(stateRoot);
    let result: BotobReleaseResult;
    try {
      result = await stage({
        stateRoot, channel: updater.channel, platform: ports.platform, env, checkOnly,
        ...(install?.version != null ? { version: install.version } : {}),
        ...(!install && selection?.newestWhenChosen !== undefined ? { namedSelection: { version: selection.version, newestWhenChosen: selection.newestWhenChosen } } : {}),
      });
    } catch {
      result = { status: "problem", reason: "Could not verify the managed BoToB release. Run `tmb-dev update` to try again." };
    }
    if (result.status === "staged" && !checkOnly) {
      const next = { version: result.version, newestWhenChosen: result.newestWhenChosen };
      try {
        if (install?.version != null && next.newestWhenChosen === undefined) throw new Error("Missing release threshold");
        if (selection?.version !== next.version || selection.newestWhenChosen !== next.newestWhenChosen) {
          writeBotobSelection(stateRoot, next);
        }
        selection = next;
      } catch {
        result = { status: "problem", version: result.version, reason: "Could not save the selected BoToB build. Check the TMB state folder and try again." };
      }
    }
    if (!checkOnly && result.status !== "available" && result.status !== "skipped") {
      try {
        writeJson(lastBotobUpdateFile(updater.options.stateDir), {
          status: result.status,
          at: new Date().toISOString(),
          version: result.version,
          ...(result.status === "problem" ? { reason: result.reason } : {}),
        } satisfies LastBotobUpdate);
      } catch {
        if (!quiet) context.err("Could not save the BoToB update result. Check the TMB state folder and its permissions.");
      }
    }

    if (!quiet) {
      if (result.status === "staged") context.out(`BoToB ${result.version} is verified and staged. ${BOTOB_ACTIVATES}`);
      if (selection && (result.status !== "staged" || selection.newestWhenChosen !== undefined)) {
        context.out(botobSelectionLine(selection));
      }
      if (result.status === "available" && selection?.version !== result.version) {
        context.out(`BoToB ${result.version} is available to stage with \`tmb-dev update\`.`);
      }
      if (result.status === "held" && checkOnly && selection?.version !== result.version) {
        context.out(`BoToB ${result.version} is the latest published build for this platform.`);
      }
      if (result.status === "skipped") return refuse(result.reason);
      if (result.status === "problem") context.err(`Could not ${checkOnly ? "check for" : "stage"} managed BoToB${result.version === undefined ? "" : ` ${result.version}`}: ${result.reason}`);
    }
    return result.status === "problem" || result.status === "skipped" ? 1 : 0;
  } finally {
    unlock?.();
  }
}
