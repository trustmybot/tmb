// The "Also asked as:" sentence at the end of a concept's text, split from what a person is shown.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { splitAskedAs } from "../../../src/topic-search.ts";

setDefaultTimeout(30_000);

const ASKED = "Also asked as: How do GitHub tickets get refreshed, and why does ~/.codex/config.toml matter?";

describe("the words a concept is also asked as", () => {
  test.each([
    ["ends the text", `It polls. It folds. ${ASKED}`, "It polls. It folds."],
    ["is a paragraph of its own", `A list of steps\n\n${ASKED}\n`, "A list of steps"],
    ["is in another case", `It polls (each repo.) ${ASKED.toUpperCase()}`, "It polls (each repo.)"],
    ["is all there is", ASKED, ""],
  ])("are apart from what is shown when their sentence %s", (_, body, shown) => {
    expect(splitAskedAs(body).shown).toBe(shown);
    expect(splitAskedAs(body).askedAs.toLowerCase()).toBe(ASKED.slice("Also asked as: ".length).toLowerCase());
  });

  test.each([
    ["has no such sentence", "It polls. It folds."],
    ["has more after it", "It polls. Also asked as: tickets. It folds."],
    ["has it inside its last sentence", "It polls. The flow is also asked as: tickets."],
    ["words it another way", "It polls. Also asked: tickets."],
    ["is empty", ""],
  ])("a text that %s is shown whole", (_, body) => {
    expect(splitAskedAs(body)).toEqual({ shown: body, askedAs: "" });
  });
});
