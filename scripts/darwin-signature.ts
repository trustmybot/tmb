// The code signature of a compiled macOS program, read and changed without a Mac, so a Linux
// machine can build every release target.
//
// Bun (1.4.5) signs a darwin-arm64 program ad hoc on any machine, and macOS accepts it. Apple silicon
// refuses to start a program whose signature is missing or does not match, so the build checks it.
// A darwin-x64 program keeps the signature of the Bun runtime it was made from, which no longer
// matches once tmb is embedded. macOS runs an Intel program without a signature, so it is taken out.
//
// Layout: Apple's <mach-o/loader.h> and <kern/cs_blobs.h>. Mach-O is little-endian here, the signature big-endian.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const MH_MAGIC_64 = 0xfeedfacf;
const HEADER_SIZE = 32;
const LC_SEGMENT_64 = 0x19;
const LC_CODE_SIGNATURE = 0x1d;
const SIGNATURE_COMMAND_SIZE = 16;
const CSMAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0;
const CSMAGIC_CODEDIRECTORY = 0xfade0c02;
const SHA256_HASH_TYPE = 2;

type Command = { type: number; at: number; size: number };

function loadCommands(file: Buffer): Command[] {
  if (file.length < HEADER_SIZE || file.readUInt32LE(0) !== MH_MAGIC_64) throw new Error("not a 64-bit macOS program");
  const commands: Command[] = [];
  let at = HEADER_SIZE;
  for (let left = file.readUInt32LE(16); left > 0; left--) {
    const size = file.readUInt32LE(at + 4);
    if (size < 8) throw new Error("a load command of the macOS program is damaged");
    commands.push({ type: file.readUInt32LE(at), at, size });
    at += size;
  }
  return commands;
}

/** The program without its code signature; the same bytes when it has none. */
export function withoutSignature(program: Buffer): Buffer {
  const commands = loadCommands(program);
  const signature = commands.find((command) => command.type === LC_CODE_SIGNATURE);
  if (!signature) return program;
  const start = program.readUInt32LE(signature.at + 8);
  const size = program.readUInt32LE(signature.at + 12);
  // Both hold for every signed program; anything else would need more than cutting the end off.
  if (signature !== commands.at(-1)) throw new Error("the code signature is not the program's last load command");
  if (start + size !== program.length) throw new Error("the code signature is not at the end of the program");
  const linkedit = commands.find((command) => command.type === LC_SEGMENT_64 && program.toString("latin1", command.at + 8, command.at + 24).replace(/\0+$/, "") === "__LINKEDIT");
  if (!linkedit) throw new Error("the macOS program has no __LINKEDIT segment");

  const unsigned = Buffer.from(program.subarray(0, start));
  unsigned.writeUInt32LE(program.readUInt32LE(16) - 1, 16);
  unsigned.writeUInt32LE(program.readUInt32LE(20) - SIGNATURE_COMMAND_SIZE, 20);
  unsigned.fill(0, signature.at, signature.at + SIGNATURE_COMMAND_SIZE);
  const fileOffset = Number(program.readBigUInt64LE(linkedit.at + 40));
  unsigned.writeBigUInt64LE(BigInt(start - fileOffset), linkedit.at + 48);
  return unsigned;
}

/** Why macOS would refuse the program's signature, or null when every page matches it. */
export function signatureProblem(program: Buffer): string | null {
  const signature = loadCommands(program).find((command) => command.type === LC_CODE_SIGNATURE);
  if (!signature) return "it has no code signature";
  const blob = program.readUInt32LE(signature.at + 8);
  if (blob + 12 > program.length || program.readUInt32BE(blob) !== CSMAGIC_EMBEDDED_SIGNATURE) return "its code signature cannot be read";
  let checked = 0;
  for (let index = 0; index < program.readUInt32BE(blob + 8); index++) {
    const directory = blob + program.readUInt32BE(blob + 12 + index * 8 + 4);
    if (program.readUInt32BE(directory) !== CSMAGIC_CODEDIRECTORY || program[directory + 37] !== SHA256_HASH_TYPE) continue;
    const hashes = directory + program.readUInt32BE(directory + 16);
    const pages = program.readUInt32BE(directory + 28);
    const end = program.readUInt32BE(directory + 32);
    const hashSize = program[directory + 36]!;
    const pageSize = 2 ** program[directory + 39]!;
    if (end !== blob || pages !== Math.ceil(end / pageSize)) return "its code signature does not cover the whole program";
    for (let page = 0; page < pages; page++) {
      const actual = createHash("sha256").update(program.subarray(page * pageSize, Math.min((page + 1) * pageSize, end))).digest();
      const signed = program.subarray(hashes + page * hashSize, hashes + (page + 1) * hashSize);
      if (!actual.subarray(0, hashSize).equals(signed)) return `its code signature does not match page ${page}`;
    }
    checked++;
  }
  return checked > 0 ? null : "its code signature holds no SHA-256 hashes";
}

/** Leaves a compiled darwin program with a signature macOS accepts: a matching one, or none on Intel. */
export function settleDarwinSignature(file: string, target: string): void {
  const program = readFileSync(file);
  if (target === "darwin-x64") {
    writeFileSync(file, withoutSignature(program));
    return;
  }
  const problem = signatureProblem(program);
  if (problem) throw new Error(`${file} would not start on a Mac: ${problem}`);
}
