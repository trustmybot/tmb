// What the host sends a session's front, as lines. The front can hold it: what arrives meanwhile is
// kept as raw bytes, a half-sent line included, until the front reads on or another build's front,
// which takes the session over, does (hand-over.ts).

import type { Readable } from "node:stream";

const NEWLINE = 10;

export class HostInput {
  /** A line the host has begun and not ended. */
  private begun: Buffer[] = [];
  /** What arrived since `hold`; null while lines are read. */
  private held: Buffer[] | null = null;
  private onArrival: () => void = () => {};
  private closed = false;

  constructor(
    private readonly input: NodeJS.ReadableStream,
    private readonly onLine: (line: string) => void,
    private readonly onEnd: () => void,
  ) {
    input.on("data", (chunk: Buffer | string) => {
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      if (this.held === null) return this.read(bytes);
      this.held.push(bytes);
      this.onArrival();
    });
    const end = () => {
      if (this.closed) return;
      this.closed = true;
      if (this.held === null) this.finish();
      else this.onArrival();
    };
    input.once("end", end);
    input.once("close", end);
  }

  /** Whether the host closed the connection. */
  get ended(): boolean {
    return this.closed;
  }

  /** Whether the host has begun a line it has not ended. */
  get midLine(): boolean {
    return this.begun.length > 0;
  }

  /** Reads no line until `release`; `onArrival` hears each time the host sends more, or closes. */
  hold(onArrival: () => void): void {
    this.held = [];
    this.onArrival = onArrival;
  }

  /** Every byte read from the host and not yet handled. */
  unread(): Buffer {
    return Buffer.concat([...this.begun, ...(this.held ?? [])]);
  }

  /** Reads what arrived since `hold`, then goes on as before it. */
  release(): void {
    const arrived = this.held ?? [];
    this.held = null;
    for (const chunk of arrived) this.read(chunk);
    if (this.closed) this.finish();
  }

  /** Stops reading for good, so an open connection no longer keeps this process alive. */
  stop(): void {
    this.held = [];
    this.onArrival = () => {};
    (this.input as Partial<Readable>).destroy?.();
  }

  /** Reads bytes as if the host had just sent them. */
  read(chunk: Buffer): void {
    let from = 0;
    for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, from)) {
      this.begun.push(chunk.subarray(from, at));
      from = at + 1;
      this.endLine();
    }
    if (from < chunk.length) this.begun.push(chunk.subarray(from));
  }

  private endLine(): void {
    // Joined before it is decoded: a character may be split between two chunks.
    const line = Buffer.concat(this.begun).toString("utf8");
    this.begun = [];
    this.onLine(line);
  }

  private finish(): void {
    if (this.midLine) this.endLine();
    this.onEnd();
  }
}
