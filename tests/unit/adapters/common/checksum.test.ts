// The checksum line a file tmb writes carries, so an update can tell an edited file from an unchanged one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { checksumState, withChecksum } from "../../../../src/adapters/common/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PREFIX = "# checksum: ";
const TEXT = "---\n# marker\nname: x\n---\n\nBody.\n";

describe("checksum line", () => {
  test("inserts the sha256 of the whole text as the given line, and the text without it is the original", () => {
    const marked = withChecksum(TEXT, PREFIX, 2);
    const lines = marked.split("\n");
    expect(lines[2]).toBe(`${PREFIX}sha256:${createHash("sha256").update(TEXT).digest("hex")}`);
    expect([...lines.slice(0, 2), ...lines.slice(3)].join("\n")).toBe(TEXT);
    expect(checksumState(marked, PREFIX)).toBe("matches");
  });

  test("a text changed anywhere, or a changed checksum, no longer matches", () => {
    const marked = withChecksum(TEXT, PREFIX, 2);
    expect(checksumState(marked.replace("Body.", "Body!"), PREFIX)).toBe("differs");
    expect(checksumState(`${marked}more\n`, PREFIX)).toBe("differs");
    expect(checksumState(marked.replace(/sha256:[0-9a-f]+/, "sha256:abc"), PREFIX)).toBe("differs");
  });

  test("a text with no checksum line anywhere has none", () => {
    expect(checksumState(TEXT, PREFIX)).toBe("none");
    expect(checksumState("", PREFIX)).toBe("none");
  });

  test("the checksum line is found at any line: one moved down by an inserted line is read, and the text differs", () => {
    const marked = withChecksum(TEXT, PREFIX, 2);
    const lines = marked.split("\n");
    const inserted = [...lines.slice(0, 2), "an inserted line", ...lines.slice(2)].join("\n");
    expect(checksumState(inserted, PREFIX)).toBe("differs");
    expect(checksumState(withChecksum(TEXT, PREFIX, 4), PREFIX)).toBe("matches");
  });

  test("the empty text and the line after the last are places too; a place outside the text is refused", () => {
    expect(checksumState(withChecksum("", PREFIX, 0), PREFIX)).toBe("matches");
    const lastLine = TEXT.split("\n").length;
    expect(checksumState(withChecksum(TEXT, PREFIX, lastLine), PREFIX)).toBe("matches");
    expect(() => withChecksum(TEXT, PREFIX, lastLine + 1)).toThrow(/checksum line's place/);
    expect(() => withChecksum(TEXT, PREFIX, -1)).toThrow(/checksum line's place/);
  });
});
