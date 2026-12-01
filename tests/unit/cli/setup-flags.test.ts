// tmb init and tmb onboard's flags.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SettingError } from "../../../src/engine/index.ts";
import { chosenVia, init, NO_REVIEW_MODE_LINE, onboard, output, PICK_CHECKS, PICK_FOLDERS, PICK_ONE, project, scripted, settings, setUpEachTest, setUpWith } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("flags", () => {
  test("answer their questions without asking and override the defaults; --yes takes the rest but not the review mode", async () => {
    writeFileSync(path.join(project, "go.mod"), "");
    await init();
    const ask = scripted([]);
    await onboard({ ask, flags: { base: "release", checks: ["make lint", "make test"], yes: true } });
    expect(ask.prompts).toEqual([]);
    expect(output).toContain(
      "--yes was given, so each question takes its default, except the review mode, which is yours to choose, and issue sync and each role's model, which stay as they are; --role, --base, --review-mode, --issue-sync, --check, --shared-folder and --role-model set them.",
    );
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "release", review_mode: null, checks: ["make lint", "make test"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(output.at(-1)).toBe(NO_REVIEW_MODE_LINE);

    // --review-mode with --yes sets it without a question, for scripts.
    await onboard({ ask, flags: { reviewMode: "truest", yes: true } });
    expect(ask.prompts).toEqual([]);
    expect(settings().review_mode).toBe("truest");
    expect(chosenVia()).toBe("onboard");
  });

  test("answer only their own question on a terminal", async () => {
    await init();
    const ask = scripted(["", ""]);
    await onboard({ ask, flags: { base: "main", reviewMode: "agile", role: "planner" } });
    // The checks, the shared folders and issue sync, whose end of input keeps it unset.
    expect(ask.prompts).toEqual([PICK_CHECKS, PICK_FOLDERS, PICK_ONE]);
    expect(settings().base_branch).toBe("main");
    expect(settings().issue_sync).toBeNull();
  });

  test("--issue-sync sets issue sync without asking, and an unknown value is refused", async () => {
    await init();
    const ask = scripted([""]);
    await onboard({ ask, flags: { base: "main", reviewMode: "agile", role: "planner", issueSync: "off" } });
    expect(ask.prompts).toEqual([PICK_CHECKS, PICK_FOLDERS]);
    expect(settings().issue_sync).toBe("off");
    await expect(onboard({ flags: { issueSync: "on" } })).rejects.toThrow(SettingError);
  });

  test("refuse an unknown review mode and a blank check before anything is written", async () => {
    await expect(onboard({ flags: { reviewMode: "strict" } })).rejects.toThrow(new SettingError('review mode must be agile or truest, got "strict"'));
    await expect(onboard({ flags: { checks: ["bun test", ""] } })).rejects.toThrow(SettingError);
    await expect(onboard({ flags: { base: " " } })).rejects.toThrow(SettingError);
    await expect(onboard({ flags: { role: "boss" } })).rejects.toThrow(SettingError);
    expect(setUpWith).toEqual([]);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
  });
});
