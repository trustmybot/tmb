// Taking the credentials out of a remote's address, before tmb records or prints it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { gitFailure, withoutCredentials, withoutKeys } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

const SECRET = "made-up-secret";

describe("withoutCredentials", () => {
  test.each([
    [`https://ana:${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    [`https://${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    [`https://ana:${SECRET}@part@example.com:8443/o/r.git`, "https://example.com:8443/o/r.git"],
    [`HTTPS://:${SECRET}@example.com`, "HTTPS://example.com"],
    [`ssh://git:${SECRET}@example.com:22/o/r.git`, "ssh://git@example.com:22/o/r.git"],
    [`from https://a:${SECRET}@example.com/a to https://b:${SECRET}@example.com/b`, "from https://example.com/a to https://example.com/b"],
  ])("takes them out (%#)", (text, clean) => {
    expect(withoutCredentials(text)).toBe(clean);
    expect(withoutKeys(text)).toBe(clean);
    expect(gitFailure({ ok: false, stdout: "", stderr: text })).toBe(clean);
  });

  test.each(["origin", "", "https://example.com/o/r.git", "https://example.com/@scope/name", "ssh://git@example.com/o/r.git", "git@example.com:o/r.git", "/srv/git/r@2.git", "file:///srv/git/r@2.git", "../r.git"])("leaves a name, or an address with none, as it is: %s", (text) => {
    expect(withoutCredentials(text)).toBe(text);
  });
});
