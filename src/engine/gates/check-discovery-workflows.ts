import { readFileSync } from "node:fs";
import path from "node:path";
import { isObject } from "../platform/index.ts";

export type WorkflowDirectory = { scripts: ReadonlySet<string>; files: ReadonlySet<string> };

const WORKFLOW_CHECKS = new Set([
  "bun test", "pytest", "ruff check .", "ruff format --check .", "cargo test", "cargo check",
  "cargo fmt --check", "cargo fmt -- --check", "cargo fmt --all -- --check", "cargo clippy", "go test ./...", "go vet ./...",
  "eslint .", "prettier --check .",
]);

function recognizedCommand(command: string, directory: WorkflowDirectory): boolean {
  if (WORKFLOW_CHECKS.has(command)) return true;
  if (/^make (check|verify|lint|test)$/.test(command)) return directory.files.has("Makefile");
  const script = /^(?:bun|npm|pnpm|yarn) run ([A-Za-z0-9:._-]+)$/.exec(command)?.[1];
  if (script !== undefined) return directory.scripts.has(script) && !/(?:^|[:._-])(?:install|deploy|publish|release)(?:$|[:._-])/i.test(script);
  return /^(?:npm|pnpm|yarn) test$/.test(command) && directory.scripts.has("test");
}

function pullRequestWorkflow(workflow: unknown): workflow is Record<string, unknown> {
  if (!isObject(workflow) || workflow.env !== undefined) return false;
  const { on } = workflow;
  return on === "pull_request" || (Array.isArray(on) && on.includes("pull_request"))
    || (isObject(on) && Object.hasOwn(on, "pull_request"));
}

function runDefaults(owner: Record<string, unknown>): Record<string, unknown> {
  return isObject(owner.defaults) && isObject(owner.defaults.run) ? owner.defaults.run : {};
}

function literalDirectory(value: unknown): string | null {
  if (value === "." || value === "./") return "";
  if (typeof value !== "string") return null;
  const parts = value.replace(/^\.\//, "").replace(/\/$/, "").split("/");
  if (!parts.every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_. -]*$/.test(part))) return null;
  return parts.join(path.sep);
}

export function workflowChecks(
  root: string,
  files: readonly string[],
  directories: ReadonlyMap<string, WorkflowDirectory>,
): { relative: string; command: string; source: string }[] {
  const checks: { relative: string; command: string; source: string }[] = [];
  for (const file of files) {
    let workflow: unknown;
    try {
      workflow = Bun.YAML.parse(readFileSync(path.join(root, file), "utf8"));
    } catch {
      continue;
    }
    if (!pullRequestWorkflow(workflow) || !isObject(workflow.jobs)) continue;
    for (const job of Object.values(workflow.jobs)) {
      if (!isObject(job) || !Array.isArray(job.steps) || job.uses !== undefined || job.container !== undefined
        || job.services !== undefined || job.env !== undefined || job.if !== undefined) continue;
      const defaults = { ...runDefaults(workflow), ...runDefaults(job) };
      for (const step of job.steps) {
        if (!isObject(step) || typeof step.run !== "string" || step.uses !== undefined || step.env !== undefined || step.if !== undefined) continue;
        const shell = step.shell ?? defaults.shell;
        if (shell !== undefined && shell !== "bash" && shell !== "sh") continue;
        const relative = literalDirectory(Object.hasOwn(step, "working-directory") ? step["working-directory"]
          : Object.hasOwn(defaults, "working-directory") ? defaults["working-directory"] : ".");
        if (relative === null) continue;
        const directory = directories.get(relative);
        const command = step.run.trim();
        if (directory !== undefined && recognizedCommand(command, directory)) checks.push({ relative, command, source: file });
      }
    }
  }
  return checks;
}
