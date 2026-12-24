// A role or skill file as it reads apart from the checksum tmb writes in it.
import { CHECKSUM_LINE_PREFIX } from "../../../../src/adapters/claude-code/host.ts";

export function withoutChecksum(text: string): string {
  return text.split("\n").filter((line) => !line.startsWith(CHECKSUM_LINE_PREFIX)).join("\n");
}
