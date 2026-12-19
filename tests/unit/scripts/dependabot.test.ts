import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../../scripts/labels.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Update = {
  "package-ecosystem": string;
  directory: string;
  "target-branch": string;
  schedule: { interval: string };
  ignore: { "dependency-name": string }[];
};

const config = Bun.YAML.parse(readFileSync(join(ROOT, ".github", "dependabot.yml"), "utf8")) as {
  version: number;
  updates: Update[];
};

describe("dependabot config", () => {
  const bun = config.updates.find((u) => u["package-ecosystem"] === "bun");

  test("updates bun dependencies at the root, on dev, on a schedule", () => {
    expect(config.version).toBe(2);
    expect(bun?.directory).toBe("/");
    expect(bun?.["target-branch"]).toBe("dev");
    expect(bun?.schedule.interval).toBe("weekly");
  });

  test("ignores the code-graph package and its platform packages", () => {
    const names = (bun?.ignore ?? []).map((i) => i["dependency-name"]);
    expect(names).toContain("@trustmybot/code-graph");
    expect(names).toContain("@trustmybot/code-graph-*");
  });
});
