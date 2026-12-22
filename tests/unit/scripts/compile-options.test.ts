// Every compiled tmb (release, the CI chain, the update scenario) takes its Bun.build options from scripts/build.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { codeGraphExternals, compileOptions } from "../../../scripts/build.ts";
import { chainCompileSpec } from "../../chain/release.ts";

setDefaultTimeout(30_000);

const noRuntimeConfig = { autoloadBunfig: false, autoloadDotenv: false, autoloadTsconfig: false, autoloadPackageJson: false };

const names = (options: Bun.BuildConfig) => (options.plugins ?? []).map((plugin) => plugin.name);

test("the chain's build options include the TypeScript script plugin and the target's externals", () => {
  const options = compileOptions(chainCompileSpec("1.2.3-dev.1", "/out/tmb", "linux-x64"));
  expect(names(options)).toContain("tmb-code-graph-typescript");
  expect(options.external).toEqual(codeGraphExternals("linux-x64"));
  expect(options.compile).toEqual({ outfile: "/out/tmb", target: "bun-linux-x64", ...noRuntimeConfig });
  expect(options.define).toEqual({ TMB_GIT_SHA: '"chain"', TMB_VERSION: '"1.2.3-dev.1"' });
});

test("a build for this machine has the plugin too, and no target", () => {
  const options = compileOptions(chainCompileSpec("1.2.3-dev.1", "/out/tmb", null));
  expect(names(options)).toContain("tmb-code-graph-typescript");
  expect(options.compile).toEqual({ outfile: "/out/tmb", ...noRuntimeConfig });
  expect(options.external).toBeUndefined();
});
