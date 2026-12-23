// A fake `gh` for the tests that open pull requests: a shell script on PATH that logs each call's
// arguments, one line per call, then runs the test's own answer. GitHub is never reached.
// On Windows a spawned `gh` skips a .cmd stand-in, so none is written and none of these stands in there.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** What `gh pr create` prints when a test gives no other answer: a pull request's address. */
export const PULL_REQUEST_URL = "https://github.com/example/project/pull/7";

export type FakeGh = {
  /** The folder holding `gh`, to put first on PATH. */
  bin: string;
  /** The file each call's arguments are appended to. */
  log: string;
};

/**
 * Writes `<dir>/fake-gh/gh`, logging to `<dir>/gh.log`. `answer` is the shell after the log line;
 * by default it prints `url`, as `gh pr create` does.
 */
export function fakeGh(dir: string, options: { answer?: string; url?: string } = {}): FakeGh {
  const bin = path.join(dir, "fake-gh");
  const log = path.join(dir, "gh.log");
  mkdirSync(bin, { recursive: true });
  const answer = options.answer ?? `echo "${options.url ?? PULL_REQUEST_URL}"`;
  const identity = path.join(bin, "identity.cjs");
  writeFileSync(identity, `const [url, ...args] = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
console.log(JSON.stringify(/^https:\\/\\//.test(url) ? [{ url, baseRefName: option("--base"), headRefName: option("--head"), headRepository: { nameWithOwner: "example/project" } }] : []));
`);
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
answer() {
${answer}
}
if [ "$1 $2" = "pr list" ]; then
  output=$(answer "$@") || exit $?
  exec '${process.execPath}' '${identity}' "$output" "$@"
fi
answer "$@"
`, { mode: 0o755 });
  return { bin, log };
}

/** A signed-out `gh`, for a test that runs a command which asks GitHub but is not about the answer. */
export function signedOutGh(dir: string): FakeGh {
  return fakeGh(dir, { answer: `echo 'You are not logged into any GitHub hosts. To log in, run: gh auth login' >&2\nexit 1` });
}

/**
 * The `gh` the preload (isolate-state.ts) puts first on PATH: it refuses every call, and appends
 * each one's arguments and folder to `log`.
 */
export function refusingGh(dir: string): FakeGh {
  const log = path.join(dir, "refused.log");
  const answer = `printf 'gh %s (in %s)\\n' "$*" "$PWD" >> '${log}'
echo 'a test ran gh without a stand-in: see tests/README.md' >&2
exit 1`;
  return { bin: fakeGh(dir, { answer }).bin, log };
}
