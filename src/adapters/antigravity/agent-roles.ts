// Which tmb role each Antigravity subagent runs. agy names the role only in the main agent's start of the
// subagent, and the subagent's own hooks carry only its conversationId, so the start's PostToolUse writes the
// pair here and the subagent's later hooks read it. The engine finds a run by its subagent only with its role.
import { renameSync } from "node:fs";
import path from "node:path";
import { type JsonObject, readJsonObject, writeJsonObject } from "../common/index.ts";
import { FILES } from "./host.ts";

/** The role of each subagent conversation tmb saw start, in the project's .tmb folder. */
export class AntigravityAgentRoles {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.agentRoles);
  }

  /** The role the subagent's start named; undefined when tmb saw no start of it or cannot read the file. */
  roleOf(projectDir: string, conversationId: string): string | undefined {
    try {
      const roles = readJsonObject(this.path(projectDir));
      const role = roles[conversationId];
      return typeof role === "string" ? role : undefined;
    } catch {
      return undefined;
    }
  }

  /** Records the subagent's role. Written to a new file renamed over the old, so a hook reading it at the same time reads either whole. */
  remember(projectDir: string, conversationId: string, role: string): void {
    const file = this.path(projectDir);
    let roles: JsonObject;
    try {
      roles = readJsonObject(file);
    } catch {
      roles = {};
    }
    const temporary = `${file}.${process.pid}.tmp`;
    writeJsonObject(temporary, { ...roles, [conversationId]: role });
    renameSync(temporary, file);
  }
}
