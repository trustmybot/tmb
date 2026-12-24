// The two builds the hot-update run moves between: the files TMB_OLD_BIN and TMB_NEW_BIN name, or
// builds of this checkout. The older one is the checkout as it is. The newer one has a later version,
// one more schema step, one more tool and one more input of a tool both have, put into the compiled sources by a Bun plugin here, so
// src/ holds nothing for this test.
import { readFileSync } from "node:fs";
import path from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { compileOptions, compileTmb } from "../../scripts/build.ts";
import { withoutCompileLeftovers } from "../../scripts/compile-leftovers.ts";
import { REPO_ROOT } from "../lib/paths.ts";

/** Any dev release is between the two, so one of them also pairs with a released build. */
const OLDER_VERSION = `${pkg.version}-dev.0`;
const NEWER_VERSION = `${pkg.version}-dev.999999`;

/** A tool both builds have, and the optional input only the newer one takes. */
export const CHANGED_TOOL = { name: "run_list", input: "hot_update_input" } as const;

/** What the newer build has and the checkout has not: in each file, text put in at the one place `at` matches. */
const ADDITIONS: { file: string; at: RegExp; text: string }[] = [
  {
    file: path.join(REPO_ROOT, "src/engine/record/schema.ts"),
    at: /(?<=export const SCHEMA_STEPS\b[^;]*)(?=\];)/g,
    text: `, "CREATE TABLE hot_update_probe (id INTEGER PRIMARY KEY)"`,
  },
  {
    file: path.join(REPO_ROOT, "src/engine/tools/handlers/operation-table.ts"),
    at: /(?<=^const DEFINITIONS = \{\n)/gm,
    text: `  hot_update_probe: {
    title: "Probe the newer build",
    permission: "record.read",
    description: "List agent runs. Only the hot-update test's newer build has this tool.",
    inputSchema: trail.runListSchema,
    run: trail.runList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
`,
  },
  {
    file: path.join(REPO_ROOT, "src/engine/tools/handlers/trail.ts"),
    at: /(?<=^export const runListSchema: InputSchema = \{\n  type: "object",\n  properties: \{\n)/gm,
    text: `    ${CHANGED_TOOL.input}: { type: "boolean", description: "Changes nothing. Only the hot-update test's newer build takes it." },
`,
  },
];

const additionsPlugin: Bun.BunPlugin = {
  name: "tmb-hot-update-additions",
  setup(build) {
    build.onLoad({ filter: /[\\/](schema|operation-table|trail)\.ts$/ }, (args) => {
      const addition = ADDITIONS.find(({ file }) => file === path.resolve(args.path));
      if (addition === undefined) return undefined;
      return { contents: readFileSync(addition.file, "utf8").replace(addition.at, () => addition.text), loader: "ts" };
    });
  },
};

/** Compiles the newer build as `compileTmb` compiles the older one, with the additions. */
async function compileNewer(outfile: string): Promise<void> {
  for (const { file, at } of ADDITIONS) {
    const places = readFileSync(file, "utf8").match(at)?.length ?? 0;
    if (places !== 1) throw new Error(`${path.relative(REPO_ROOT, file)} has ${places} places that match ${at}, not one; update ADDITIONS in tests/agent-run/hot-update-builds.ts`);
  }
  const options = compileOptions({ outfile, version: NEWER_VERSION, gitSha: "test" });
  const cwd = process.cwd();
  // Tailwind reads class names from the current folder.
  process.chdir(REPO_ROOT);
  try {
    const result = await withoutCompileLeftovers(REPO_ROOT, () => Bun.build({ ...options, plugins: [additionsPlugin, ...(options.plugins ?? [])] }));
    if (!result.success) throw new Error(`the newer build failed: ${result.logs.join("\n")}`);
  } finally {
    process.chdir(cwd);
  }
}

/** The older and the newer tmb's files: the ones given, and a build of this checkout in `folder` for each one not given. */
export async function buildPair(folder: string, given: { old?: string; new?: string }): Promise<{ old: string; new: string }> {
  const pair = { old: given.old ?? path.join(folder, "older", "tmb-dev"), new: given.new ?? path.join(folder, "newer", "tmb-dev") };
  // One after the other: compiles in one folder would remove each other's temp files.
  if (!given.old) await compileTmb({ outfile: pair.old, version: OLDER_VERSION, gitSha: "test" });
  if (!given.new) await compileNewer(pair.new);
  return pair;
}
