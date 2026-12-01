// tmb onboard's question of each role's model, on a host that offers models.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type HostAdapter } from "../../../src/adapters/index.ts";
import { type ModelAdvice, SettingError, type SubagentRole } from "../../../src/engine/index.ts";
import { auditCount, fakeHost, init, onboard, output, scripted, settings, setUpEachTest } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

/** A host that offers models for the worker and the reviewer, with made-up names, and keeps each set of role files it is asked to write. */
function modelHost(): HostAdapter & { written: SubagentRole[][] } {
  const advice: ModelAdvice = {
    choices: (role) =>
      role === "worker" || role === "reviewer"
        ? [
            { model: "model-a", effort: "mid", label: "Model A, mid effort", detail: "A fair pair for most work.", reason: "it suits this work" },
            { model: "model-b", label: "Model B", detail: "A cheaper model for light work." },
          ]
        : [],
    startOn: "Name the model on that one start.",
  };
  const written: SubagentRole[][] = [];
  return Object.assign(fakeHost("a", true), {
    recommendModels: advice,
    written,
    writeRoles(_projectDir: string, roles: readonly SubagentRole[]) {
      written.push([...roles]);
      return ["wrote the role files"];
    },
  });
}

const pairOf = (roles: SubagentRole[] | undefined, name: string) => {
  const role = roles?.find((entry) => entry.name === name);
  return role?.model === undefined ? null : role.effort === undefined ? role.model : `${role.model}:${role.effort}`;
};

describe("each role's model", () => {
  test("on a terminal, is asked after issue sync, Enter taking the host's recommended pair, and the role files are rewritten", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    // Enter for the branch, the mode, the checks, the folders and issue sync; Enter for the worker's model, the session's for the reviewer.
    const ask = scripted(["main", "", "", "", "", "", "3"]);
    await onboard({ adapters: [host], ask });
    const pickModel = "Type a number, or type a model's name as your host knows it, or a model's name, a colon and an effort, or press Enter for 1: ";
    expect(ask.prompts.slice(-2)).toEqual([pickModel, pickModel]);
    expect(output).toContain("Which model and effort should the worker run on?");
    expect(output).toContain("  3. Same as this session: No model of its own: it runs on whatever the session that starts it runs on. That may be the dearest model, so it may use the most tokens.");
    expect(settings().role_models).toEqual({ reviewer: { model: "session" }, worker: { model: "model-a", effort: "mid" } });
    expect(output).toContain("  role models: reviewer session, worker model-a:mid");
    expect(output).toContain("wrote the role files");
    expect(pairOf(host.written.at(-1), "worker")).toBe("model-a:mid");
    // The session's pair is stored as the role's own, so it runs on the session's model and effort, not its header's.
    expect(pairOf(host.written.at(-1), "reviewer")).toBe("session");
  });

  test("a re-run offers the stored pair first, Enter keeps it, and the role files are left alone", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    await onboard({ adapters: [host], flags: { roleModels: ["worker=model-b", "reviewer=own-model:deep"], yes: true } });
    const writes = host.written.length;
    const ask = scripted(["", "", "", "", "", "", ""]);
    await onboard({ adapters: [host], ask, flags: { base: "main" } });
    expect(output).toContain("  1. Model B (stored now): A cheaper model for light work.");
    expect(output).toContain("  1. own-model, deep effort (stored now): The model you typed earlier stays. tmb offers no word on what it does or costs.");
    expect(settings().role_models).toEqual({ worker: { model: "model-b" }, reviewer: { model: "own-model", effort: "deep" } });
    expect(host.written).toHaveLength(writes);
  });

  test("--role-model sets a role's pair without asking, <role>=session stores the session's, and the role files follow", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    const ask = scripted([]);
    await onboard({ adapters: [host], ask, flags: { roleModels: ["worker=model-a:mid", "reviewer=Model-X"], yes: true } });
    expect(ask.prompts).toEqual([]);
    expect(settings().role_models).toEqual({ worker: { model: "model-a", effort: "mid" }, reviewer: { model: "Model-X" } });
    // A pair with no effort takes no effort, not the header's.
    expect(pairOf(host.written.at(-1), "reviewer")).toBe("Model-X");
    await onboard({ adapters: [host], flags: { roleModels: ["reviewer=session"], yes: true } });
    expect(settings().role_models).toEqual({ worker: { model: "model-a", effort: "mid" }, reviewer: { model: "session" } });
    expect(pairOf(host.written.at(-1), "reviewer")).toBe("session");
    expect(pairOf(host.written.at(-1), "worker")).toBe("model-a:mid");
  });

  test("--yes and a run with no terminal leave the role models as they are", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    await onboard({ adapters: [host], flags: { yes: true } });
    await onboard({ adapters: [host] });
    expect(settings().role_models).toBeNull();
    await onboard({ adapters: [host], flags: { roleModels: ["worker=model-b"], yes: true } });
    const writes = host.written.length;
    await onboard({ adapters: [host], flags: { yes: true } });
    await onboard({ adapters: [host] });
    expect(settings().role_models).toEqual({ worker: { model: "model-b" } });
    expect(host.written).toHaveLength(writes);
  });

  test("--role-model refuses a flag with no role, an empty model, and a role that runs no subagent, storing nothing", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    const before = auditCount();
    await expect(onboard({ adapters: [host], flags: { roleModels: ["model-a"] } })).rejects.toThrow(SettingError);
    await expect(onboard({ adapters: [host], flags: { roleModels: ["worker=:mid"] } })).rejects.toThrow(SettingError);
    await expect(onboard({ adapters: [host], flags: { roleModels: ["planner=model-a"], base: "release", yes: true } })).rejects.toThrow(/not planner/);
    expect(auditCount()).toBe(before);
    expect(settings().base_branch).toBeNull();
  });
});
