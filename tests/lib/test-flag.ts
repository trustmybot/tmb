// The test preload (isolate-state.ts) sets TMB_TEST=1, under which a project's record is looked
// for only in the folder given (trustmybot/tmb#444). A test that proves the climb from a subfolder
// to its project turns the flag off for itself, here.
import { afterEach, beforeEach } from "bun:test";

/** Unsets TMB_TEST for each test of the calling describe block (or file), and puts it back after. */
export function useParentClimb(): void {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.TMB_TEST;
    delete process.env.TMB_TEST;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.TMB_TEST;
    else process.env.TMB_TEST = saved;
  });
}

/** A child process's environment without TMB_TEST, so the tmb it starts climbs to the project. */
export function withParentClimb<T extends Record<string, string | undefined>>(env: T): T {
  const copy = { ...env };
  delete copy.TMB_TEST;
  return copy;
}
