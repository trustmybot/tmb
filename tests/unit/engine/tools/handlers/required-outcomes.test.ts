// An issue's required-outcomes section (IP-10): unmet, met and struck-out items of the task list
// under "## Required outcomes", up to the next heading of the same or higher level.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { requiredOutcomes } from "../../../../../src/engine/record/required-outcomes.ts";

setDefaultTimeout(30_000);

describe("requiredOutcomes", () => {
  test("a body with no section has none", () => {
    expect(requiredOutcomes("")).toBeNull();
    expect(requiredOutcomes("## Context\n\n- [ ] not an outcome")).toBeNull();
  });

  test("sorts unmet, met and struck-out items, whatever the box of a struck-out one", () => {
    const body = ["Intro", "", "## Required outcomes", "", "- [ ] login works", "- [x] logout works", "- [X] signup works", "- [ ] ~~export works~~", "- [x] ~~import works~~", "- a plain bullet", "text"].join("\n");
    expect(requiredOutcomes(body)).toEqual({ unmet: ["login works"], met: ["logout works", "signup works"], removed: ["~~export works~~", "~~import works~~"], sections: 1 });
  });

  test("the section ends at the next heading of the same or higher level, not at a lower one", () => {
    const body = ["# Title", "## Required outcomes", "- [x] one", "### Detail", "- [ ] two", "## Notes", "- [ ] three", "# Other", "- [ ] four"].join("\n");
    expect(requiredOutcomes(body)).toEqual({ unmet: ["two"], met: ["one"], removed: [], sections: 1 });
  });

  test("counts nested and indented items, with any bullet marker and CRLF line ends", () => {
    const body = ["## Required outcomes", "- [x] parent", "  - [ ] child", "    * [ ] grandchild", "+ [x] plus"].join("\r\n");
    expect(requiredOutcomes(body)).toEqual({ unmet: ["child", "grandchild"], met: ["parent", "plus"], removed: [], sections: 1 });
  });

  test("reads the heading only as written: another case or level is not the section", () => {
    expect(requiredOutcomes("## required outcomes\n- [ ] a")).toBeNull();
    expect(requiredOutcomes("### Required outcomes\n- [ ] a")).toBeNull();
    expect(requiredOutcomes("## Required outcomes and more\n- [ ] a")).toBeNull();
  });

  test("reads every section: an unticked item in a second section is unmet, and both are counted", () => {
    const body = ["## Required outcomes", "- [x] first", "", "## Notes", "text", "", "## Required outcomes", "- [ ] second"].join("\n");
    expect(requiredOutcomes(body)).toEqual({ unmet: ["second"], met: ["first"], removed: [], sections: 2 });
  });

  test("a second section inside a fence is not counted", () => {
    const body = ["## Required outcomes", "- [x] first", "```md", "## Required outcomes", "- [ ] example", "```"].join("\n");
    expect(requiredOutcomes(body)).toEqual({ unmet: [], met: ["first"], removed: [], sections: 1 });
  });

  test("ordered tasks and partially struck text remain outstanding", () => {
    const body = "## Required outcomes\n1. [ ] first\n2) [ ] ~~old~~ remaining\n- [ ] ~~old~~ remaining ~~more~~\n3. [ ] ~~removed~~\n4. [x] done";
    expect(requiredOutcomes(body)).toEqual({ unmet: ["first", "~~old~~ remaining", "~~old~~ remaining ~~more~~"], met: ["done"], removed: ["~~removed~~"], sections: 1 });
  });

  test("a section with no task list has no outcomes", () => {
    expect(requiredOutcomes("## Required outcomes\n\nSee below.")).toEqual({ unmet: [], met: [], removed: [], sections: 1 });
  });

  test("a section shown only inside a fenced code block is no section", () => {
    expect(requiredOutcomes("Example:\n\n```md\n## Required outcomes\n- [ ] a\n```")).toBeNull();
    expect(requiredOutcomes("~~~text\n## Required outcomes\n- [ ] a\n~~~")).toBeNull();
  });

  test("a fenced example inside a real section adds no outcome", () => {
    const body = ["## Required outcomes", "", "- [ ] real one", "", "````md", "```", "- [ ] example", "```", "- [x] still example", "````", "- [x] real two"].join("\n");
    expect(requiredOutcomes(body)).toEqual({ unmet: ["real one"], met: ["real two"], removed: [], sections: 1 });
  });
});
