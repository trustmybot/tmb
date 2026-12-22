// Finding the record ids that stand alone in text tmb would send to GitHub, where nobody can open
// them, and the refusal that names them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { bareIdRefusal, findBareIds } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ID = "01M9XVA5B5T2183QBHN0BNTTPJ";
const OTHER = "01MA33F6G1PD6Q7172Y9V04D86";

describe("findBareIds", () => {
  test("finds an id in plain text, upper or lower case, each once, upper case, in order", () => {
    expect(findBareIds(`Review ${ID} passed.`)).toEqual([ID]);
    expect(findBareIds(`see ${ID.toLowerCase()}`)).toEqual([ID]);
    expect(findBareIds(`${OTHER} then ${ID}, and ${OTHER} again`)).toEqual([OTHER, ID]);
    expect(findBareIds(`(${ID})`)).toEqual([ID]);
  });

  test("an id inside a localhost or 127.0.0.1 dashboard link is not bare; one beside it still is", () => {
    expect(findBareIds(`Local only: http://localhost:7477/#/issues/${ID}`)).toEqual([]);
    expect(findBareIds(`[the issue](http://127.0.0.1:7478/#/issues/${ID})`)).toEqual([]);
    expect(findBareIds(`http://localhost:7477/#/issues/${ID} and ${OTHER}`)).toEqual([OTHER]);
    expect(findBareIds(`https://example.com/#/issues/${ID}`)).toEqual([ID]);
  });

  test("a 26-character run inside a longer word, such as a 40-character commit sha, is not an id", () => {
    expect(findBareIds("Reviewed by the tmb reviewer: pass at 0123456789abcdef0123456789abcdef01234567.")).toEqual([]);
    expect(findBareIds(`x${ID}`)).toEqual([]);
    expect(findBareIds(`${ID}_y`)).toEqual([]);
  });

  test("text with no id, an empty text, a first character past 7 and a letter outside Crockford's alphabet hold none", () => {
    expect(findBareIds("")).toEqual([]);
    expect(findBareIds("Name it by its title.")).toEqual([]);
    expect(findBareIds(`8${ID.slice(1)}`)).toEqual([]);
    expect(findBareIds(`${ID.slice(0, 25)}U`)).toEqual([]);
  });
});

describe("bareIdRefusal", () => {
  test("names each id and how to name the record instead", () => {
    expect(bareIdRefusal("the body", [ID])).toBe(
      `the body holds the record id ${ID}, which nobody on GitHub can open, so nothing was sent: name it by its title, with its GitHub link once it is on GitHub, or its dashboard link marked local only`,
    );
    expect(bareIdRefusal("the body", [ID, OTHER])).toContain(`the record ids ${ID}, ${OTHER}`);
  });
});
