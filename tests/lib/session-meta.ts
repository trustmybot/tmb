// The session id a host puts in a tool call's `_meta`, as the test servers read it.
export function readSessionId(meta: unknown): string | null {
  if (typeof meta !== "object" || meta === null) return null;
  const id = (meta as Record<string, unknown>).sessionId;
  return typeof id === "string" ? id : null;
}
