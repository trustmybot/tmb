// The downloaded code-graph: which target it is for, which versions a program takes, and the list of
// names its check asks for.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CODE_GRAPH_RANGE, codeGraphAddonFile, codeGraphRangeOf, codeGraphTarget, takesCodeGraph } from "../../../../src/engine/graph/copy.ts";
import { CODE_GRAPH_MCP_NAMES, CODE_GRAPH_NAMES } from "../../../../src/engine/graph/names.ts";
import { programOf } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

test("the lists hold exactly the names index.ts and former-field-names.ts in src/engine/graph take from code-graph", () => {
  const folder = path.resolve(import.meta.dir, "..", "..", "..", "..", "src", "engine", "graph");
  const source = ["index.ts", "former-field-names.ts"].map((file) => readFileSync(path.join(folder, file), "utf8")).join("\n");
  const taken = (module: string): string[] => {
    const destructured = new RegExp(`export const \\{([^}]*)\\} = ${module};`).exec(source)![1]!.match(/\w+/g)!;
    const read = [...source.matchAll(new RegExp(`\\b${module}\\.(\\w+)`, "g"))].map((match) => match[1]!);
    return [...new Set([...destructured, ...read])].sort();
  };
  expect([...CODE_GRAPH_NAMES].sort() as string[]).toEqual(taken("cg"));
  expect([...CODE_GRAPH_MCP_NAMES].sort() as string[]).toEqual(taken("mcp"));
});

test.each([
  ["darwin", "arm64", false, "darwin-arm64"],
  ["linux", "x64", false, "linux-x64-gnu"],
  ["linux", "x64", true, "linux-x64-musl"],
  ["win32", "x64", false, "win32-x64-msvc"],
] as const)("the target of %s %s, musl %s, is %s", (platform, arch, musl, target) => {
  expect(codeGraphTarget(platform, arch, () => musl)).toBe(target);
  expect(codeGraphAddonFile(target)).toBe(`code-graph.${target}.node`);
});

describe("the range", () => {
  test.each([
    ["tmb-dev", null],
    ["tmb-local", null],
    ["tmb-rc", CODE_GRAPH_RANGE],
    ["tmb", CODE_GRAPH_RANGE],
    ["tmb-1.2.3", CODE_GRAPH_RANGE],
  ])("of %s is %s", (name, range) => {
    expect(codeGraphRangeOf(programOf(name, "1.2.3"))).toBe(range);
  });

  test.each([
    ["0.1.0-dev.59.gh216", false],
    ["0.1.0-dev.100.gh1", false],
    ["0.1.0-rc.1", false],
    ["0.1.0-rc.2", true],
    ["0.1.0-rc.3", true],
    ["0.1.0", true],
    ["0.1.9", true],
    ["0.2.0-dev.1.gh1", false],
    ["0.2.0", false],
  ])("holds %s: %s", (version, inside) => {
    expect(Bun.semver.satisfies(version, CODE_GRAPH_RANGE)).toBe(inside);
  });
});

describe("the versions a program takes", () => {
  const RELEASES = ["0.1.0-rc.2", "0.1.0-rc.3", "0.1.0"];
  const DEVELOPMENT_BUILDS = ["0.1.0-rc.2.dev.60.gh217", "0.1.0-dev.60.gh217", "0.1.0-rc.2.dev"];
  const taken = (name: string, versions: string[]) => versions.filter((version) => takesCodeGraph(programOf(name, "1.2.3"), version));

  test.each(["tmb-rc", "tmb", "tmb-1.2.3"])("%s takes candidates and stable releases in its range, and no development build", (name) => {
    expect(taken(name, [...RELEASES, ...DEVELOPMENT_BUILDS, "0.2.0"])).toEqual(RELEASES);
  });

  test("only `dev` as a whole part of the prerelease makes a development build", () => {
    const others = ["0.1.0-rc.2.devel.1", "0.1.0-rc.2.x-dev.1", "0.1.0+build.dev"];
    expect(taken("tmb", others)).toEqual(others);
  });

  test.each(["tmb-dev", "tmb-local"])("%s takes any version", (name) => {
    const any = [...RELEASES, ...DEVELOPMENT_BUILDS, "0.2.0"];
    expect(taken(name, any)).toEqual(any);
  });
});
