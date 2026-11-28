// The terminal a person answers questions on.
import { createInterface, type Interface } from "node:readline";

/** Shows a prompt and reads one line; null once input has ended. */
export type Ask = (prompt: string) => Promise<string | null>;

/** Asks on a terminal, one line per question, until closed. */
export class TerminalPrompt {
  private readonly lines: Interface;
  private readonly next: AsyncIterator<string>;

  /** Input has closed: readline shows no further prompt. */
  private closed = false;
  /** Every line of input has been given out. */
  private ended = false;

  constructor(
    input: NodeJS.ReadableStream,
    private readonly output: NodeJS.WritableStream,
  ) {
    this.lines = createInterface({ input, output, terminal: true });
    this.next = this.lines[Symbol.asyncIterator]();
    this.lines.once("close", () => {
      this.closed = true;
    });
  }

  readonly ask: Ask = async (prompt) => {
    if (this.ended) return null;
    // Once input has closed there is no one to read a prompt, and readline refuses to show one; lines it already read are still answers.
    const shown = !this.closed;
    if (shown) {
      this.lines.setPrompt(prompt);
      this.lines.prompt();
    }
    const line = await this.next.next();
    if (!line.done) return line.value;
    this.ended = true;
    // The prompt is left without its answer: what is said next starts on a line of its own.
    if (shown) this.output.write("\n");
    return null;
  };

  close(): void {
    this.lines.close();
  }
}
