import { createHash } from "node:crypto";

export const BOTOB_MAX_JSON_BYTES = 64 * 1024;
export const BOTOB_MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const OBJECT_ID = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const MACH_CPU_TYPE = { arm64: 0x0100000c, x64: 0x01000007 };

export type BotobMacArchitecture = keyof typeof MACH_CPU_TYPE;

export function isBotobVersion(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 120) return false;
  const parsed = SEMVER.exec(value);
  return parsed?.[0] === value && !(parsed[4]?.split(".").some(part => /^0\d+$/.test(part)) ?? false);
}

export function isBotobBuildId(value: unknown): value is string {
  return typeof value === "string" && OBJECT_ID.exec(value)?.[0] === value;
}

export function isBotobSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256.exec(value)?.[0] === value;
}

export function hasBotobReleaseMetadata(saved: Record<string, unknown>): saved is
  Record<string, unknown> & { commit: string; executableSha256: string } {
  const isAssetId = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const isAssetDigest = (value: unknown) => value === null || isBotobSha256(value);
  return isBotobBuildId(saved.commit)
    && isAssetId(saved.archiveId) && isAssetId(saved.checksumId)
    && isAssetDigest(saved.archiveDigest) && isAssetDigest(saved.checksumDigest)
    && isBotobSha256(saved.executableSha256);
}

export function botobSha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function hasBotobArchitecture(bytes: Buffer, arch: BotobMacArchitecture): boolean {
  return bytes.length >= 32 && bytes.readUInt32LE(0) === 0xfeedfacf
    && bytes.readUInt32LE(4) === MACH_CPU_TYPE[arch] && bytes.readUInt32LE(12) === 2;
}
