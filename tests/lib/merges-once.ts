// Git's merge of a text, run once for the same texts, for a test that merges them again in thousands of orders. It is still git's own
// answer: the engine's `mergeFile` makes each one the first time.
import { afterAll, beforeAll, spyOn } from "bun:test";
import * as git from "../../src/engine/platform/git.ts";

/** Registers it for the calling test file, and puts `mergeFile` back after it. */
export function mergeSameTextsOnce(): void {
  let spy: { mockRestore(): void } | undefined;
  beforeAll(() => {
    const merge = git.mergeFile;
    const merged = new Map<string, ReturnType<typeof merge>>();
    spy = spyOn(git, "mergeFile").mockImplementation((texts, markerSize) => {
      const key = JSON.stringify([texts.base, texts.mine, texts.theirs, markerSize]);
      const known = merged.get(key);
      if (known !== undefined) return known === null ? null : { ...known };
      const answer = merge(texts, markerSize);
      // One that failed, as on a busy machine, is tried again.
      if (answer !== null) merged.set(key, answer);
      return answer;
    });
  });
  afterAll(() => spy?.mockRestore());
}
