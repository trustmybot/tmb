// An issue's note box: Note or Decision is chosen on the dashboard's segmented control, told by
// weight and aria-checked as well as colour, reached by keyboard, and saved as the kind it names.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ComposerRun } from "./composer-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let run: ComposerRun;

beforeAll(async () => {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "composer-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  run = JSON.parse(out) as ComposerRun;
});

const at = (step: string) => run.views.find((v) => v.step === step)!;
const NOTE_CHOSEN = [
  { name: "Note", role: "radio", checked: "true", tabStop: true, bold: true },
  { name: "Decision", role: "radio", checked: "false", tabStop: false, bold: false },
];

describe("the note box's Record as choice", () => {
  test("it is a radio group named Record as, not a browser-native dropdown, and its label does not wrap", () => {
    expect(at("loaded")).toMatchObject({ selects: 0, group: "Record as", labelText: "Record as", labelWraps: false });
  });

  test("Note is chosen at first, and the chosen one is told by weight and aria-checked", () => {
    expect(at("loaded")).toMatchObject({ options: NOTE_CHOSEN, submit: "Add Note" });
  });

  test("an arrow key moves the focus and the choice to Decision", () => {
    expect(at("arrow right")).toMatchObject({
      options: [
        { name: "Note", checked: "false", tabStop: false, bold: false, focused: false },
        { name: "Decision", checked: "true", tabStop: true, bold: true, focused: true },
      ],
      submit: "Record Decision",
    });
  });

  test("saving goes back to Note, and a click chooses too", () => {
    expect(at("decision saved")).toMatchObject({ options: NOTE_CHOSEN, submit: "Add Note" });
    expect(at("note clicked")).toMatchObject({ options: NOTE_CHOSEN, submit: "Add Note" });
  });

  test("the kinds sent are note by default and decision when chosen", () => {
    expect(run.sent).toEqual([
      { url: "/api/issues/I1/comment", body: { body: "first", kind: "note" } },
      { url: "/api/issues/I1/comment", body: { body: "second", kind: "decision" } },
      { url: "/api/issues/I1/comment", body: { body: "third", kind: "note" } },
    ]);
  });
});
