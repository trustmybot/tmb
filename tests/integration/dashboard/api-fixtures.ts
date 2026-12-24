// How the dashboard's tests read its api and drive its pages in a browser.
import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { REPO_ROOT } from "../../lib/paths.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";

/** The JSON a GET of `url`, of `repo` when given, answers with 200. */
export async function readApi<T>(url: URL, repo?: string): Promise<T> {
  if (repo !== undefined) url.searchParams.set("repo", repo);
  const res = await fetch(url);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

/** Runs render-page.ts on the dashboard at `url` through `steps`, in a process of its own. */
export function renderSteps(url: string, steps: RenderStep[], extraArgs: string[] = [], env?: Record<string, string>): RenderedStep[] {
  const script = path.join(import.meta.dir, "render-page.ts");
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, url, JSON.stringify(steps), ...extraArgs], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, ...env } });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}
