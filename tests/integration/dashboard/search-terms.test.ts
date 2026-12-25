// The "Also asked as:" sentence at the end of a concept's or an area's text, put there and split from what a person is shown.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { joinSearchTerms, splitSearchTerms } from "../../../src/topic-search.ts";

setDefaultTimeout(30_000);

const ASKED = "Also asked as: How do GitHub tickets get refreshed, and why does ~/.codex/config.toml matter?";

describe("the words a concept is also asked as", () => {
  test.each([
    ["ends the text", `It polls. It folds. ${ASKED}`, "It polls. It folds."],
    ["is a paragraph of its own", `A list of steps\n\n${ASKED}\n`, "A list of steps"],
    ["is in another case", `It polls (each repo.) ${ASKED.toUpperCase()}`, "It polls (each repo.)"],
    ["is all there is", ASKED, ""],
  ])("are apart from what is shown when their sentence %s", (_, body, shown) => {
    expect(splitSearchTerms(body).shown).toBe(shown);
    expect(splitSearchTerms(body).searchTerms.toLowerCase()).toBe(ASKED.slice("Also asked as: ".length).toLowerCase());
  });

  test.each([
    ["has no such sentence", "It polls. It folds."],
    ["has more after it", "It polls. Also asked as: tickets. It folds."],
    ["has it inside its last sentence", "It polls. The flow is also asked as: tickets."],
    ["words it another way", "It polls. Also asked: tickets."],
    ["is empty", ""],
  ])("a text that %s is shown whole", (_, body) => {
    expect(splitSearchTerms(body)).toEqual({ shown: body, searchTerms: "" });
  });

  test.each(["Reads the remote", "Reads the remote.", "Cart (and more?)", "Two. Sentences"])("put after %p are read back apart from it", (shown) => {
    for (const searchTerms of ["refresh, tickets", "refresh, why is it stale, and who asked?"]) expect(splitSearchTerms(joinSearchTerms(shown, searchTerms)!)).toEqual({ shown, searchTerms });
    expect(joinSearchTerms(shown, " ")).toBe(shown);
  });

  test("of more than one sentence cannot be put after a text", () => {
    expect(joinSearchTerms("Reads the remote", "stale? tickets")).toBeNull();
  });
});
