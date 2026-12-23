// The signature of a macOS program built on any machine (scripts/darwin-signature.ts), on small
// made-up programs: a header, a __LINKEDIT segment, a signature command, code, then the signature.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { settleDarwinSignature, signatureProblem, withoutSignature } from "../../../scripts/darwin-signature.ts";

setDefaultTimeout(30_000);

const PAGE = 4096;
const CODE_END = 2 * PAGE + 100;
const LINKEDIT_START = PAGE;
const SEGMENT_AT = 32;
const SIGNATURE_AT = SEGMENT_AT + 72;

/** A program of three pages with a matching signature. */
function signedProgram(): Buffer {
  const code = Buffer.alloc(CODE_END, 7);
  code.fill(0, 0, 512);
  code.writeUInt32LE(0xfeedfacf, 0);
  code.writeUInt32LE(2, 16);
  code.writeUInt32LE(72 + 16, 20);
  code.writeUInt32LE(0x19, SEGMENT_AT);
  code.writeUInt32LE(72, SEGMENT_AT + 4);
  code.write("__LINKEDIT", SEGMENT_AT + 8, "latin1");
  code.writeBigUInt64LE(BigInt(LINKEDIT_START), SEGMENT_AT + 40);
  const directorySize = 44 + 3 * 32;
  const size = 20 + directorySize;
  code.writeBigUInt64LE(BigInt(CODE_END + size - LINKEDIT_START), SEGMENT_AT + 48);
  code.writeUInt32LE(0x1d, SIGNATURE_AT);
  code.writeUInt32LE(16, SIGNATURE_AT + 4);
  code.writeUInt32LE(CODE_END, SIGNATURE_AT + 8);
  code.writeUInt32LE(size, SIGNATURE_AT + 12);

  const signature = Buffer.alloc(size);
  signature.writeUInt32BE(0xfade0cc0, 0);
  signature.writeUInt32BE(size, 4);
  signature.writeUInt32BE(1, 8);
  signature.writeUInt32BE(20, 16);
  signature.writeUInt32BE(0xfade0c02, 20);
  signature.writeUInt32BE(directorySize, 24);
  signature.writeUInt32BE(44, 20 + 16);
  signature.writeUInt32BE(3, 20 + 28);
  signature.writeUInt32BE(CODE_END, 20 + 32);
  signature[20 + 36] = 32;
  signature[20 + 37] = 2;
  signature[20 + 39] = 12;
  for (let page = 0; page < 3; page++) {
    createHash("sha256").update(code.subarray(page * PAGE, Math.min((page + 1) * PAGE, CODE_END))).digest().copy(signature, 20 + 44 + page * 32);
  }
  return Buffer.concat([code, signature]);
}

function settled(program: Buffer, target: string): Buffer {
  const folder = mkdtempSync(path.join(tmpdir(), "tmb-darwin-signature-"));
  try {
    const file = path.join(folder, "program");
    writeFileSync(file, program);
    settleDarwinSignature(file, target);
    return readFileSync(file);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe("an Apple silicon program", () => {
  test("with a matching signature is left as it is", () => {
    const program = signedProgram();
    expect(settled(program, "darwin-arm64").equals(program)).toBe(true);
  });

  test("changed after it was signed fails the build, wherever the change is", () => {
    for (const at of [1000, PAGE + 5, CODE_END - 1]) {
      const program = signedProgram();
      program[at] = 9;
      expect(() => settled(program, "darwin-arm64")).toThrow(`does not match page ${Math.floor(at / PAGE)}`);
    }
  });

  test("with no signature fails the build", () => {
    expect(() => settled(withoutSignature(signedProgram()), "darwin-arm64")).toThrow("has no code signature");
  });

  test("whose signature leaves the end of the program out fails the build", () => {
    const program = signedProgram();
    program.writeUInt32BE(2 * PAGE, CODE_END + 20 + 32);
    program.writeUInt32BE(2, CODE_END + 20 + 28);
    expect(signatureProblem(program)).toContain("does not cover the whole program");
  });
});

describe("an Intel program", () => {
  test("loses its signature, and the rest of it stays", () => {
    const program = signedProgram();
    const unsigned = settled(program, "darwin-x64");
    expect(unsigned.length).toBe(CODE_END);
    expect(signatureProblem(unsigned)).toBe("it has no code signature");
    expect(Number(unsigned.readBigUInt64LE(SEGMENT_AT + 48))).toBe(CODE_END - LINKEDIT_START);
    expect(unsigned.subarray(512).equals(program.subarray(512, CODE_END))).toBe(true);
  });

  test("with no signature stays as it is", () => {
    const unsigned = withoutSignature(signedProgram());
    expect(withoutSignature(unsigned).equals(unsigned)).toBe(true);
  });

  test("with data after its signature is refused, not cut", () => {
    expect(() => withoutSignature(Buffer.concat([signedProgram(), Buffer.alloc(8)]))).toThrow("not at the end");
  });
});

test("a file that is no macOS program is refused", () => {
  expect(() => withoutSignature(Buffer.alloc(64))).toThrow("not a 64-bit macOS program");
});
