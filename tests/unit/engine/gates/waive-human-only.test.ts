setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// Only the Human waives a review, from the command line after a typed yes: no agent role holds
// feature.waive or task.waive, a project grants neither to one, and an agent's call is refused with
// the command the Human runs instead.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, humanOnlyStep, isHumanStep, mayTake, OPERATIONS, requirePermission, roleChangeRefusal } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

const HUMAN: Actor = { kind: "human" };
const agent = (role: string): Actor => ({ kind: "agent", role, host: "host-a" }) as Actor;
const AGENT_ROLES = ["planner", "worker", "reviewer"] as const;
const WAIVERS = [
  { permission: "feature.waive", operation: "feature_waive", input: { feature: "feat/a", reason: "the Human said so" }, command: "feature waive <name> --reason <text>" },
  { permission: "task.waive", operation: "task_waive", input: { id: "01KA0000000000000000000000", reason: "the Human said so" }, command: "task waive <id> --reason <text>" },
] as const;

async function refusalOf(call: () => unknown): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

describe("only the Human waives a review", () => {
  let scratch: string;
  let store: Store;
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "tmb-waive-"));
    const opened = openCopiedProjectStore(scratch);
    if (!opened.ok) throw opened.error;
    store = opened.store;
  });
  afterEach(() => {
    store.close();
    rmSync(scratch, { recursive: true, force: true });
  });
  const context = () => ({ projectDir: scratch });

  for (const waiver of WAIVERS) {
    for (const role of AGENT_ROLES) {
      test(`the ${role} does not hold ${waiver.permission}, and its ${waiver.operation} is refused with the Human's command`, async () => {
        expect(mayTake(agent(role), waiver.permission)).toBe(false);
        const refused = await refusalOf(() => OPERATIONS[waiver.operation].run(store, agent(role), waiver.input, context()));
        expect(refused.code).toBe("refused");
        expect(refused.message).toContain(`(${waiver.permission})`);
        expect(refused.message).toContain("only the Human waives");
        expect(refused.message).toContain(waiver.command);
        expect((await refusalOf(() => requirePermission(agent(role), waiver.permission))).message).toBe(refused.message);
      });
    }

    test(`a project grants ${waiver.permission} to no agent role, and a grant already recorded gives none`, () => {
      for (const role of [...AGENT_ROLES, "designer"]) {
        expect(roleChangeRefusal(role, waiver.permission, "grant")).toContain("is the Human's alone");
        expect(mayTake(agent(role), waiver.permission, [{ role, permission: waiver.permission, change: "grant" }])).toBe(false);
      }
    });

    test(`the Human's ${waiver.operation} from the command line still passes the permission gate`, async () => {
      const step = humanOnlyStep(waiver.command.split(" ").slice(0, 2));
      expect(step?.permission).toBe(waiver.permission);
      expect(isHumanStep(waiver.permission)).toBe(true);
      expect(mayTake(HUMAN, waiver.permission)).toBe(true);
      // Past the gate, the operation looks for the branch or task, which this empty project lacks.
      const refused = await refusalOf(() => OPERATIONS[waiver.operation].run(store, HUMAN, waiver.input, context()));
      expect(refused.message).not.toContain(`(${waiver.permission})`);
    });
  }
});
