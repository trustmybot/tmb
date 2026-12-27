// Taking the credentials out of a remote's address, before tmb records or prints it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { gitFailure, withoutCredentials, withoutKeys } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

const SECRET = "made-up-secret";
/** Put together here, so no secret scanner reads one in the file: a token with a vendor's prefix, and one with none. */
const TOKEN = ["gh" + "p", "Ab1c".repeat(9)].join("_");
const PLAIN_TOKEN = "0a1b2c3d".repeat(5);

describe("withoutCredentials", () => {
  test.each([
    [`https://ana:${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    [`https://${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    [`https://ana:${SECRET}@part@example.com:8443/o/r.git`, "https://example.com:8443/o/r.git"],
    [`HTTPS://:${SECRET}@example.com`, "HTTPS://example.com"],
    [`ssh://git:${SECRET}@example.com:22/o/r.git`, "ssh://git@example.com:22/o/r.git"],
    [`https://ana:pa?${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    [`https://ana:pa"${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    [`https://ana:${SECRET}@h.example?mail=a@b.c`, "https://h.example?mail=a@b.c"],
    [`{"url":"https://ana:${SECRET}@h.example","mail":"a@b.c"}`, '{"url":"https://h.example","mail":"a@b.c"}'],
    [`https://example.com/o/r.git?token=${SECRET}`, "https://example.com/o/r.git"],
    [`https://example.com?access_token=${SECRET}&ref=main`, "https://example.com?ref=main"],
    [`https://example.com/r?a=1&user=ana&password=${SECRET}&b=2#top`, "https://example.com/r?a=1&b=2#top"],
    [`https://example.com/r?next=https://b.example?API_KEY=${SECRET}`, "https://example.com/r?next=https://b.example"],
    [`https://example.com/r#id_token=${SECRET}`, "https://example.com/r"],
    [`unable to access 'https://example.com/r?private_token=${SECRET}/': no`, "unable to access 'https://example.com/r': no"],
    [`ssh://${TOKEN}@example.com/o/r.git`, "ssh://example.com/o/r.git"],
    [`ssh://${PLAIN_TOKEN}:x@example.com/o/r.git`, "ssh://example.com/o/r.git"],
    [`${TOKEN}@example.com:o/r.git`, "example.com:o/r.git"],
    [`${PLAIN_TOKEN}@example.com:o/r.git`, "example.com:o/r.git"],
    [`https://example.com/${TOKEN}/r.git`, "https://example.com/<removed>/r.git"],
    [`https://example.com/r?q=${TOKEN}`, "https://example.com/r?q=<removed>"],
    [`from https://a:${SECRET}@example.com/a to https://b:${SECRET}@example.com/b`, "from https://example.com/a to https://example.com/b"],
  ])("takes them out (%#)", (text, clean) => {
    expect(withoutCredentials(text)).toBe(clean);
    expect(withoutKeys(text)).toBe(clean);
    expect(gitFailure({ ok: false, stdout: "", stderr: text })).toBe(clean);
  });

  test("keeps a repo's name of plain words after a vendor's word, and takes out a key there", () => {
    const start = ["sk", "admin", ""].join("-");
    for (const name of ["dashboard-redesign", "translations_update-2"]) expect(withoutCredentials(`https://example.com/o/${start}${name}.git`)).toBe(`https://example.com/o/${start}${name}.git`);
    for (const key of ["Ab1c".repeat(9), `dashboard-redesign-${"Ab1c".repeat(5)}`]) expect(withoutCredentials(`https://example.com/o/${start}${key}.git`)).toBe("https://example.com/o/<removed>.git");
  });

  // Each character that may end an address's host, in a password typed as it is.
  const MARKS = ["#", "?", '"', "<", ">", "\\n", "\\\\", '\\"'];

  test("takes out a password with any character in it, after a name or an e-mail address", () => {
    for (const mark of MARKS)
      for (const login of ["ana", "", "first.last", "ana@corp.example", "ana%40corp.example"])
        for (const password of [`pa${mark}${SECRET}`, `${mark}${SECRET}`, `1a${mark}${SECRET}`, `123456${mark}${SECRET}`, `99999${mark}${SECRET}`, `p!${mark}${SECRET}${mark}x`])
          for (const [scheme, user] of [["https", ""], ["ssh", login === "" ? "" : `${login}@`]] as const)
            for (const clean of [withoutCredentials, withoutKeys]) expect(clean(`${scheme}://${login}:${password}@h.example/r`)).toBe(`${scheme}://${user}h.example/r`);
  });

  test("keeps what cannot be told from an address with a host, as CONFIG.md names it", () => {
    for (const text of ["https://ana:123?rest@h.example/r", "https://ana?rest@h.example/r", 'https://ana"rest@h.example/r']) expect(withoutCredentials(text)).toBe(text);
    expect(withoutCredentials("https://ana:pa@part#rest@h.example/r")).toBe("https://part#rest@h.example/r");
  });

  test.each(["origin", "", "https://example.com/o/r.git", "https://example.com/@scope/name", "ssh://git@example.com/o/r.git", "git@example.com:o/r.git", "deploy-the-website@example.com:o/r.git", "ssh://first.last@example.com:2022/r", "/srv/git/r@2.git", "file:///srv/git/r@2.git", "../r.git", "https://h.example?mail=a@b.c", "https://h.example:8443#a@b.c", "https://[::1]:80?mail=a@b.c", '{"url":"https://h.example","mail":"a@b.c"}', JSON.stringify(JSON.stringify({ url: "https://h.example", mail: "a@b.c" })), "https://h.example/r?ref=main&keyword=a&page=2", "https://example.com/o/sk-learn-pipeline-for-the-nightly-build.git"])("leaves a name, or an address with none, as it is: %s", (text) => {
    expect(withoutCredentials(text)).toBe(text);
    expect(withoutKeys(text)).toBe(text);
  });
});
