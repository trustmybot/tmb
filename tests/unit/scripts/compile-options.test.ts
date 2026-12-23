// Every compiled tmb (release, the CI chain, the update scenario) takes its Bun.build options from scripts/build.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { compileOptions } from "../../../scripts/build.ts";
import { chainCompileSpec } from "../../chain/release.ts";

setDefaultTimeout(30_000);

const NO_CODE_GRAPH = ["@trustmybot/code-graph", "@trustmybot/code-graph/*", "@trustmybot/code-graph-*"];
const noRuntimeConfig = { autoloadBunfig: false, autoloadDotenv: false, autoloadTsconfig: false, autoloadPackageJson: false };

test("the chain's build is for its target, and packs no code-graph", () => {
  const options = compileOptions(chainCompileSpec("1.2.3-dev.1", "/out/tmb", "linux-x64"));
  expect(options.external).toEqual(NO_CODE_GRAPH);
  expect(options.compile).toEqual({ outfile: "/out/tmb", target: "bun-linux-x64", ...noRuntimeConfig });
  expect(options.define).toEqual({ TMB_GIT_SHA: '"chain"', TMB_VERSION: '"1.2.3-dev.1"' });
});

test("a build for this machine packs no code-graph either, and has no target", () => {
  const options = compileOptions(chainCompileSpec("1.2.3-dev.1", "/out/tmb", null));
  expect(options.compile).toEqual({ outfile: "/out/tmb", ...noRuntimeConfig });
  expect(options.external).toEqual(NO_CODE_GRAPH);
});
