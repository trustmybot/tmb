import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const source = path.resolve(import.meta.dir, "../native/botob-enrollment/main.m");
const marker = Buffer.from("BTB_ENROLLMENT_INTEGRATION_V1\0").toString("hex");
const architectures = ["arm64", "x86_64"] as const;
const maxBytes = 512 * 1024;

function run(executable: string, args: string[]): string {
  const answer = spawnSync(executable, args, { encoding: "utf8", timeout: 30_000 });
  if (answer.error || answer.status !== 0) throw new Error(answer.error?.message ?? answer.stderr.trim());
  return answer.stdout.trim();
}

export function verifyEnrollmentHelper(file: string): void {
  if (run("/usr/bin/lipo", ["-archs", file]).split(/\s+/).sort().join(" ") !== architectures.join(" ")) {
    throw new Error("The Codex enrollment helper needs both macOS architectures.");
  }
  for (const arch of architectures) {
    const dump = run("/usr/bin/otool", ["-arch", arch, "-X", "-s", "__TEXT", "__btb_enroll", file]);
    const bytes = dump.split("\n").flatMap(line => line.trim().split(/\s+/).slice(1))
      .map(word => word.match(/../g)?.reverse().join("") ?? "").join("");
    if (bytes !== marker) throw new Error(`The ${arch} enrollment helper has no valid BoToB marker.`);
  }
  run("/usr/bin/codesign", ["--verify", "--strict", "--all-architectures", file]);
}

export function buildEnrollmentHelper(file: string): void {
  const destination = path.resolve(file);
  mkdirSync(path.dirname(destination), { recursive: true });
  run("/usr/bin/xcrun", ["clang", ...architectures.flatMap(arch => ["-arch", arch]), "-fobjc-arc", "-Wall", "-Wextra", "-Werror",
    "-mmacosx-version-min=12.0", "-framework", "Foundation", "-lsqlite3", source, "-o", destination]);
  run("/usr/bin/codesign", ["--force", "--sign", "-", destination]);
  verifyEnrollmentHelper(destination);
}

export function enrollmentHelperDefine(file: string): string {
  const size = statSync(file).size;
  if (size === 0 || size > maxBytes) throw new Error("The bundled Codex enrollment helper has an invalid size.");
  const data = readFileSync(file);
  if (data.length !== size) throw new Error("The Codex enrollment helper changed during bundling.");
  return JSON.stringify({ data: data.toString("base64"), sha256: createHash("sha256").update(data).digest("hex") });
}

if (import.meta.main) {
  const [output, ...extra] = process.argv.slice(2);
  if (!output || extra.length) throw new Error("Usage: bun scripts/botob-enrollment-helper.ts <output>");
  buildEnrollmentHelper(output);
}
