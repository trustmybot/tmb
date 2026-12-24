// The HandlerError a refused call throws, for a test that checks its kind and message.
import { HandlerError } from "../../src/engine/tools/handlers/index.ts";

const NOT_REFUSED = "expected a HandlerError, but the call succeeded";

/** The refusal `call` throws; any other error is thrown on, and a call that returns fails the test. */
export function refusal(call: () => unknown): HandlerError {
  try {
    call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error(NOT_REFUSED);
}

/** `refusal` for a call that answers a promise. */
export async function asyncRefusal(call: () => unknown): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error(NOT_REFUSED);
}
