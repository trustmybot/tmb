// Whether a post on the remote mentions the project's account: its login after an at sign, as GitHub reads one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { isMention, mentionsAccount, teamsMentioned } from "../../../src/syncer/mentions.ts";

setDefaultTimeout(30_000);

const BOB = new Set(["bob"]);

describe("a login after an at sign", () => {
  test.each([
    ["@bob", "alone"],
    ["Hey @bob, look", "in a sentence"],
    ["cc @BoB", "whatever the case"],
    ["(@bob)", "in brackets"],
    ["thanks @bob.", "before a full stop that ends the text"],
    ["thanks @bob. More", "before a full stop and a space"],
    ["first line\n@bob second", "at the start of a line"],
    ["> quoted @bob", "in a quote"],
    ["@alice and @bob", "after another mention"],
  ])("%j mentions the account: %s", (text) => {
    expect(mentionsAccount(text, BOB)).toBe(true);
  });

  test.each([
    ["", "an empty text"],
    ["bob", "the login with no at sign"],
    ["@bob-smith", "a longer login that starts with it"],
    ["@bobby", "a longer login with no hyphen"],
    ["@my-bob", "a longer login that ends with it"],
    ["a@bob.com", "an email address"],
    ["@bob.com", "a domain"],
    ["@bob_1", "a name with an underscore"],
    ["@bob/team", "a team of an organization of that name"],
    ["@org/bob", "a team of that name"],
    ["mail@bob", "an at sign inside a word"],
  ])("%j does not: %s", (text) => {
    expect(mentionsAccount(text, BOB)).toBe(false);
  });

  test("any login of several counts, and a login the setting gives in capitals is found", () => {
    expect(mentionsAccount("ping @carol", new Set(["bob", "carol"]))).toBe(true);
    expect(mentionsAccount("ping @carol", new Set(["Carol"]))).toBe(true);
    expect(mentionsAccount("ping @dave", new Set(["bob", "carol"]))).toBe(false);
  });

  test("with no account set, or none named, nothing is a mention", () => {
    expect(mentionsAccount("@bob", null)).toBe(false);
    expect(mentionsAccount("@bob", new Set())).toBe(false);
  });
});

describe("text in code is skipped, as GitHub skips it", () => {
  test("an inline code span, with one backtick or several", () => {
    expect(mentionsAccount("run `notify @bob` now", BOB)).toBe(false);
    expect(mentionsAccount("run ``notify ` @bob`` now", BOB)).toBe(false);
    expect(mentionsAccount("run `notify` @bob", BOB)).toBe(true);
  });

  test("an inline code span separates a word from a mention", () => {
    expect(mentionsAccount("mail`inline`@bob", BOB)).toBe(true);
  });

  test("a fenced code block, with backticks or tildes, an info string, or left open to the end", () => {
    expect(mentionsAccount("see:\n```\n@bob\n```\ndone", BOB)).toBe(false);
    expect(mentionsAccount("see:\n```sh\necho @bob\n```", BOB)).toBe(false);
    expect(mentionsAccount("~~~\n@bob\n~~~", BOB)).toBe(false);
    expect(mentionsAccount("```\n@bob never closed", BOB)).toBe(false);
    expect(mentionsAccount("````\n```\n@bob\n```\n````", BOB)).toBe(false);
  });

  test("a mention beside the code still counts", () => {
    expect(mentionsAccount("```\ncode\n```\n@bob see above", BOB)).toBe(true);
    expect(mentionsAccount("@bob\n```\ncode\n```", BOB)).toBe(true);
  });

  test("a lone backtick in another paragraph hides nothing", () => {
    expect(mentionsAccount("it's a ` tick\n\n@bob look\n\nand ` another", BOB)).toBe(true);
  });
});

describe("a fenced code block in a list item", () => {
  test.each([
    ["a bullet's line", "- ```sh\n  code\n\n  NAME\n  ```\n"],
    ["a numbered item's line", "1. ```\n   code\n\n   NAME\n   ```\n"],
    ["a numbered item's line, with a bracket", "10) ~~~\n    code\n\n    NAME\n    ~~~\n"],
    ["a nested item's line", "- one\n  - ```\n    code\n\n    NAME\n    ```\n"],
    ["a line that opens two items", "- 1. ```\n     code\n\n     NAME\n     ```\n"],
    ["an item's later line", "1. one\n\n   ```\n   code\n\n   NAME\n   ```\n"],
    ["a nested item's later line", "- one\n  - two\n    ```\n    code\n\n    NAME\n    ```\n"],
    ["a line whose marker a tab follows", "-\t```\n\tcode\n\n\tNAME\n\t```\n"],
    ["a space-indented marker with tab-indented content", " -  ```\n\tNAME\n\t```\n"],
  ])("opened on %s hides a name inside it and none after it", (_, block) => {
    expect(mentionsAccount(block.replace("NAME", "@bob"), BOB)).toBe(false);
    expect(mentionsAccount(`${block}@bob look`, BOB)).toBe(true);
    expect(mentionsAccount(`${block}\n- @bob look`, BOB)).toBe(true);
  });

  test("left open, it ends with its list item", () => {
    expect(mentionsAccount("- ```\n  @bob\n\n  @bob", BOB)).toBe(false);
    expect(mentionsAccount("- ```\n  code\n\n@bob look", BOB)).toBe(true);
    expect(mentionsAccount("- ```\n  code\n- @bob look", BOB)).toBe(true);
    expect(mentionsAccount("- one\n  - ```\n    code\n  @bob look", BOB)).toBe(true);
  });

  test("a fence shown inside it, indented past the item's content by four spaces, does not close it", () => {
    expect(mentionsAccount("- ```\n      ```\n  @bob\n  ```", BOB)).toBe(false);
  });

  test("outside a list, a fence left open still hides the rest", () => {
    expect(mentionsAccount("- one\n\n```\ncode\n\n- two\n\n@bob", BOB)).toBe(false);
    expect(mentionsAccount("  ```\n  code\n@bob", BOB)).toBe(false);
    expect(mentionsAccount("* * *\n  ```\n  code\n@bob", BOB)).toBe(false);
  });
});

describe("a post by the account itself", () => {
  test("is no mention, whatever the case of its login", () => {
    expect(isMention({ body: "note to self @bob", author: "Bob" }, BOB)).toBe(false);
    expect(isMention({ body: "ping @carol", author: "bob" }, new Set(["bob", "carol"]))).toBe(false);
  });

  test("anyone else's is, and so is one with no author", () => {
    expect(isMention({ body: "hey @bob", author: "ann" }, BOB)).toBe(true);
    expect(isMention({ body: "hey @bob", author: null }, BOB)).toBe(true);
    expect(isMention({ body: "hey there", author: "ann" }, BOB)).toBe(false);
  });
});

describe("a team after an at sign", () => {
  const TEAMS = new Set(["core", "web_ui"]);
  const found = (body: string, author: string | null = "ann") => teamsMentioned({ body, author }, "octo", TEAMS, BOB);

  test.each([
    ["@octo/core", ["core"]],
    ["cc @Octo/CORE, please", ["core"]],
    ["(@octo/web_ui) and @octo/core.", ["web_ui", "core"]],
    ["@octo/core @octo/core", ["core"]],
  ])("%j mentions %j", (body, slugs) => {
    expect(found(body)).toEqual(slugs);
  });

  test.each(["", "octo/core", "@octo", "@core", "@acme/core", "@octo/core-extra", "@octo/core_2", "@octo/core/x", "@octo/core.md", "x@octo/core", "`@octo/core`", "~~~\n@octo/core\n~~~"])("%j mentions none", (body) => {
    expect(found(body)).toEqual([]);
  });

  test("the account's own post mentions none, and with no team known none is found", () => {
    expect(found("@octo/core", "Bob")).toEqual([]);
    expect(found("@octo/core", null)).toEqual(["core"]);
    expect(teamsMentioned({ body: "@octo/core", author: "ann" }, "octo", new Set(), BOB)).toEqual([]);
  });
});
