import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

setDefaultTimeout(30_000);

type Step = { uses?: string; with?: Record<string, unknown> };

function pinErrors(steps: Step[]): string[] {
  const errors: string[] = [];
  let versionFile: string | undefined;
  for (const step of steps) {
    if (step.uses?.startsWith("actions/checkout@") && step.with?.repository === undefined) {
      versionFile = path.posix.join(String(step.with?.path ?? ""), ".bun-version");
    }
    if (!step.uses?.startsWith("oven-sh/setup-bun@")) continue;
    if (step.with && "bun-version" in step.with) errors.push("sets bun-version directly");
    if (!versionFile) errors.push("runs before this repository is checked out");
    else if (step.with?.["bun-version-file"] !== versionFile) errors.push(`must read ${versionFile}`);
  }
  return errors;
}

test("rejects setup-bun with its own version after a checkout", () => {
  expect(pinErrors([
    { uses: "actions/checkout@v4", with: { path: "source" } },
    { uses: "oven-sh/setup-bun@v2", with: { "bun-version": "1.4", "bun-version-file": "source/.bun-version" } },
  ])).toEqual(["sets bun-version directly"]);
});

test("every workflow sets up Bun from the checked-out .bun-version", () => {
  const root = path.resolve(import.meta.dir, "../..");
  const workflows = path.join(root, ".github/workflows");
  const errors: string[] = [];
  for (const file of readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
    const workflow = Bun.YAML.parse(readFileSync(path.join(workflows, file), "utf8")) as {
      jobs: Record<string, { steps?: Step[] }>;
    };
    for (const [job, { steps = [] }] of Object.entries(workflow.jobs)) {
      errors.push(...pinErrors(steps).map((error) => `${file} / ${job}: ${error}`));
    }
  }
  expect(errors).toEqual([]);
  expect(readFileSync(path.join(root, ".bun-version"), "utf8").trim()).toMatch(/^\d+\.\d+\.\d+$/);
});
