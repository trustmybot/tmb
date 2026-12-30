import { mkdirSync } from "node:fs";
import path from "node:path";
import { stageBotobRelease, type BotobReleaseResult } from "./botob-release.ts";
import { readJson, writeJson } from "./update-state.ts";
import type { Updater } from "./updater.ts";

export const BOTOB_RELEASES_DIR = "botob-releases";
export const PLACE_BOTOB_VARIABLE = "TMB_PLACE_BOTOB";

type BotobUpdateContext = {
  compiled: boolean;
  env: NodeJS.ProcessEnv;
  ports: { platform: NodeJS.Platform };
  out: (text: string) => void;
  err: (text: string) => void;
};

type LastBotobUpdate = {
  status: "staged" | "problem";
  at: string;
  version?: string;
  reason?: string;
};

const lastBotobUpdateFile = (stateDir: string) => path.join(stateDir, BOTOB_RELEASES_DIR, "last-check.json");

export function lastBotobUpdate(stateDir: string): LastBotobUpdate | null {
  return readJson<LastBotobUpdate>(lastBotobUpdateFile(stateDir));
}

export async function updateBotob(
  updater: Updater,
  context: BotobUpdateContext,
  { checkOnly = false, quiet = false }: { checkOnly?: boolean; quiet?: boolean } = {},
  stage: typeof stageBotobRelease = stageBotobRelease,
): Promise<void> {
  const { env, ports } = context;
  if (!context.compiled || !updater.active || updater.channel !== "dev"
      || env.TMB_NO_BOTOB_INSTALL === "1" || ports.platform !== "darwin"
      || (process.arch !== "arm64" && process.arch !== "x64")) return;

  const stateRoot = path.join(updater.options.stateDir, BOTOB_RELEASES_DIR);
  let result: BotobReleaseResult;
  try {
    result = await stage({ stateRoot, channel: updater.channel, platform: ports.platform, env, checkOnly });
  } catch {
    result = { status: "problem", reason: "Could not verify the managed BoToB release. Run `tmb-dev update` to try again." };
  }
  if (!checkOnly && (result.status === "staged" || result.status === "problem")) {
    try {
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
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
  if (quiet) return;
  if (result.status === "available") context.out(`BoToB ${result.version} is available to stage with \`tmb-dev update\`.`);
  if (result.status === "staged") context.out(`BoToB ${result.version} is verified and staged. Activation is separate.`);
  if (result.status === "problem") context.err(`Could not ${checkOnly ? "check for" : "stage"} managed BoToB${result.version === undefined ? "" : ` ${result.version}`}: ${result.reason}`);
}
