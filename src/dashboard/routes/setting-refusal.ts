// How a route answers a setting the engine refuses.
import { SettingError } from "../../engine/index.ts";
import { HttpError } from "../http/index.ts";

/** Runs `use`, answering a setting the engine refuses in its own words rather than as an internal error. */
export function inEnginesWords<T>(use: () => T): T {
  try {
    return use();
  } catch (error) {
    if (error instanceof SettingError) throw new HttpError(400, "invalid_input", error.message);
    throw error;
  }
}
