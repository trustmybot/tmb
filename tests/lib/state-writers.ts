// What the engine writes into tmb's state folder, for a test of a module above it: the last error, the
// feedback setting and the explanation style.
import { setExplanationStyle } from "../../src/engine/explain/style.ts";
import { keepLastError } from "../../src/engine/feedback/last-error.ts";
import { setFeedback } from "../../src/engine/feedback/setting.ts";

export function writeEngineState(stateDir: string): void {
  keepLastError(stateDir, { at: new Date().toISOString(), command: "doctor", message: "boom", stack: null });
  setFeedback(stateDir, "stable", "off");
  setExplanationStyle(stateDir, "adaptive");
}
