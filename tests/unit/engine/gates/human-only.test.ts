// Steps only the Human may take (trustmybot/tmb#179): which commands they are.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { humanOnlyStep } from "../../../../src/engine/gates/human-only.ts";

setDefaultTimeout(30_000);

describe("humanOnlyStep", () => {
  test("both waivers, a role change, a project skill install or removal, tmb remove, tmb purge, tmb freeze and tmb unfreeze are the Human's; tmb update and the rest are not", () => {
    expect(humanOnlyStep(["feature", "waive", "feat/a", "--reason", "x"])?.command).toBe("tmb feature waive");
    expect(humanOnlyStep(["feature", "waive", "feat/x", "--reason", "x"])?.command).toBe("tmb feature waive");
    expect(humanOnlyStep(["remove"])?.command).toBe("tmb remove");
    expect(humanOnlyStep(["remove", "--host", "claude-code"])?.command).toBe("tmb remove");
    expect(humanOnlyStep(["purge", "web"])?.command).toBe("tmb purge");
    expect(humanOnlyStep(["freeze", "--reason", "x"])).toMatchObject({ permission: "project.freeze", command: "tmb freeze" });
    expect(humanOnlyStep(["freeze"])?.permission).toBe("project.freeze");
    expect(humanOnlyStep(["unfreeze"])).toMatchObject({ permission: "project.freeze", command: "tmb unfreeze" });
    expect(humanOnlyStep(["role", "grant", "worker", "task.abandon"])?.permission).toBe("permissions.manage");
    expect(humanOnlyStep(["role", "revoke", "planner", "feature.waive"])?.command).toBe("tmb role revoke");
    expect(humanOnlyStep(["skill", "install", "tidy-css", "--role", "worker"])).toMatchObject({ permission: "extension.install", command: "tmb skill install" });
    expect(humanOnlyStep(["skill", "remove", "tidy-css"])).toMatchObject({ permission: "extension.remove", command: "tmb skill remove" });
    expect(humanOnlyStep(["session", "rename", "alpha", "beta"])).toMatchObject({ permission: "session.rename", command: "tmb session rename" });
    for (const args of [["session", "list"], ["skill", "list"], ["skill"], ["update"], ["role", "list"], ["onboard", "--review-mode", "agile"], ["onboard", "--review-mode=truest"], ["task", "close", "T-1"], ["feature", "pr", "feat/a"], ["init"], []]) {
      expect(humanOnlyStep(args)).toBeNull();
    }
  });

  test("tmb uninstall is the Human's own step, tmb.uninstall", () => {
    expect(humanOnlyStep(["uninstall"])).toMatchObject({ permission: "tmb.uninstall", command: "tmb uninstall" });
  });

  test("no `tmb issue` command is the Human's step", () => {
    for (const args of [["issue", "list"], ["issue", "show", "X"], ["issue", "publish", "X"], ["issue"]]) expect(humanOnlyStep(args)).toBeNull();
  });
});
