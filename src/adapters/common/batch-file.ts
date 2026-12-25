// Running a host program that is a batch file. On Windows an npm install of a host puts `<program>.cmd`
// on the PATH, and starting one with no shell is refused with EINVAL, so cmd.exe has to run it. cmd.exe
// reads the command line itself, and a batch file's %* reads it once more, so each argument is written
// to come out of both as it went in. The rules are those of Rust's standard library for a batch file
// (library/std/src/sys/args/windows.rs, append_bat_arg and make_bat_command_line).

/** What to give spawn: with `verbatim`, the arguments are the command line's own text (windowsVerbatimArguments). */
export type ProgramCall = { file: string; args: string[]; verbatim: boolean };

/** An argument of only these needs no quotes for cmd.exe; any other ASCII character does. */
const PLAIN = /^[\w#$+\-./:@\\\x80-\uffff]+$/;

/** Escapes `%` so cmd.exe with `/e:ON` outputs a literal `%` instead of expanding a variable. */
const escapePercent = (text: string) => text.replace(/%/g, "%%cd:~,%");

function batchArgument(argument: string): string {
  if (/[\r\n\0]/.test(argument)) throw new Error("a batch file takes no argument with a line break or NUL in it");
  const text = escapePercent(
    // Backslashes are doubled before a quote, and the quote itself is doubled, which keeps cmd.exe inside the quotes.
    argument.replace(/(\\*)"/g, '$1$1""'),
  );
  return PLAIN.test(argument) && !argument.endsWith("\\") ? text : `"${text.replace(/\\+$/, "$&$&")}"`;
}

/** How to start `binary` with `args`, each passed as it is: straight, or through cmd.exe for a batch file on Windows. */
export function programCall(
  binary: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  commandShell = process.env.ComSpec || "cmd.exe",
): ProgramCall {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(binary)) return { file: binary, args: [...args], verbatim: false };
  if (/[\r\n\0"]/.test(binary)) throw new Error("a batch file path cannot contain a quote, line break, or NUL");
  // /d runs no AutoRun command, /e:ON is what makes `%cd:~,%` work, and /v:OFF leaves `!` alone.
  return {
    file: commandShell,
    args: ["/e:ON", "/v:OFF", "/d", "/c", `"${[`"${escapePercent(binary)}"`, ...args.map(batchArgument)].join(" ")}"`],
    verbatim: true,
  };
}
