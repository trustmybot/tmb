// Steps only the Human may take (trustmybot/tmb#179): which commands they are.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { humanOnlyStep } from "../../../../src/engine/gates/human-only.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("humanOnlyStep", () => {
  test("both waivers, setting the review mode, a role change, tmb remove, tmb purge, tmb freeze and tmb unfreeze are the Human's; tmb update and the rest are not", () => {
    expect(humanOnlyStep(["feature", "waive", "feat/a", "--reason", "x"])?.command).toBe("tmb feature waive");
    expect(humanOnlyStep(["task", "waive", "T-1", "--reason", "x"])?.command).toBe("tmb task waive");
    expect(humanOnlyStep(["onboard", "--review-mode", "agile", "--yes"])?.command).toBe("tmb onboard --review-mode");
    expect(humanOnlyStep(["onboard", "--review-mode=truest"])?.command).toBe("tmb onboard --review-mode");
    expect(humanOnlyStep(["remove"])?.command).toBe("tmb remove");
    expect(humanOnlyStep(["remove", "--host", "claude-code"])?.command).toBe("tmb remove");
    expect(humanOnlyStep(["purge", "web"])?.command).toBe("tmb purge");
    expect(humanOnlyStep(["freeze", "--reason", "x"])).toMatchObject({ action: "project.freeze", command: "tmb freeze" });
    expect(humanOnlyStep(["freeze"])?.action).toBe("project.freeze");
    expect(humanOnlyStep(["unfreeze"])).toMatchObject({ action: "project.freeze", command: "tmb unfreeze" });
    expect(humanOnlyStep(["role", "grant", "worker", "task.drop"])?.action).toBe("permissions.manage");
    expect(humanOnlyStep(["role", "revoke", "planner", "task.waive"])?.command).toBe("tmb role revoke");
    expect(humanOnlyStep(["skill", "install", "tidy-css", "--role", "worker"])).toMatchObject({ action: "extension.install", command: "tmb skill install" });
    expect(humanOnlyStep(["skill", "remove", "tidy-css"])).toMatchObject({ action: "extension.remove", command: "tmb skill remove" });
    for (const args of [["skill", "list"], ["skill"], ["update"], ["role", "list"], ["onboard", "--yes"], ["onboard", "--base", "main"], ["task", "close", "T-1"], ["feature", "pr", "feat/a"], ["init"], []]) {
      expect(humanOnlyStep(args)).toBeNull();
    }
  });

  test("publishing an issue is the Human's; listing and showing issues are not", () => {
    expect(humanOnlyStep(["issue", "publish", "01KA0000000000000000000000"])).toMatchObject({ action: "issue.publish", command: "tmb issue publish" });
    expect(humanOnlyStep(["issue", "publish", "X", "--json"])?.action).toBe("issue.publish");
    for (const args of [["issue", "list"], ["issue", "show", "X"], ["issue"]]) expect(humanOnlyStep(args)).toBeNull();
  });
});
