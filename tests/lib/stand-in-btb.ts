// A stand-in for BoToB's client `btb`: it writes down each call with the session the host's variables name, and answers from files of its folder.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { executableIn } from "./stand-in-process.ts";

export type StandInBtb = {
  /** The folder to put on PATH. */
  readonly bin: string;
  /** Each call so far: the session it was made in, `-` for none, and its arguments. */
  calls(): string[];
  forget(): void;
  /** Has the session alone hold the name, as after a confirmed join. */
  hold(hostSessionId: string, name: string): void;
  /** What `--version` prints. */
  version(text: string): void;
  /** Has the calls of `command` hang, or none. */
  hang(command: string | null): void;
  /** How each send ends once it read the text: an exit code, or `killed`. */
  sendEnds(how: number | "killed"): void;
  /** The text of each send so far. */
  sent(): string[];
};

export function standInBtb(folder: string): StandInBtb {
  const bin = path.join(folder, "btb-bin");
  const at = (name: string) => path.join(bin, name);
  executableIn(
    bin,
    "btb",
    `#!/bin/sh
here='${bin}'
session="\${CLAUDE_CODE_SESSION_ID:-\${CODEX_THREAD_ID:--}}"
echo "$session $*" >> "$here/calls"
if [ "$(cat "$here/hangs")" = "$1" ]; then exec sleep 20; fi
case "$1" in
  --version) cat "$here/version" ;;
  history) echo "text for people"; grep -qxF -- "$session $2" "$here/held" ;;
  send) cat >> "$here/sent"; printf '\\036' >> "$here/sent"; echo "text for people"; echo "more of it" >&2; end="$(cat "$here/send-ends")"; [ "$end" = killed ] && kill -9 $$; exit "$end" ;;
  *) exit 1 ;;
esac
`,
  );
  const put = (name: string, text: string) => writeFileSync(at(name), text);
  put("held", "");
  put("hangs", "");
  put("send-ends", "0");
  put("version", "0.1.0\n");
  return {
    bin,
    calls: () => (existsSync(at("calls")) ? readFileSync(at("calls"), "utf8").trim().split("\n") : []),
    forget: () => rmSync(at("calls"), { force: true }),
    hold: (hostSessionId, name) => put("held", `${hostSessionId} ${name}\n`),
    version: (text) => put("version", `${text}\n`),
    hang: (command) => put("hangs", command ?? ""),
    sendEnds: (how) => put("send-ends", String(how)),
    sent: () => (existsSync(at("sent")) ? readFileSync(at("sent"), "utf8").split("\x1e").slice(0, -1) : []),
  };
}
