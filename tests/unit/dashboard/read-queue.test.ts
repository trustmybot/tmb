// The queue behind reads that one press can start by the dozen: how many run at once, in what order, and which never run.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readQueue } from "../../../src/dashboard/web/api/readQueue.ts";

setDefaultTimeout(30_000);

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a queue of reads", () => {
  test("runs as many as its limit at once and the rest in the order asked, also after one that fails", async () => {
    const queued = readQueue(2);
    const started: number[] = [];
    const gates = [0, 1, 2, 3].map(() => Promise.withResolvers<number>());
    const { signal } = new AbortController();
    const answers = gates.map(({ promise }, n) => queued(signal, () => (started.push(n), promise)).catch((error: Error) => error.message));
    await turn();
    expect(started).toEqual([0, 1]);
    gates[1]!.reject(new Error("refused"));
    await turn();
    expect(started).toEqual([0, 1, 2]);
    for (const n of [0, 2, 3]) gates[n]!.resolve(n);
    expect(await Promise.all(answers)).toEqual([0, "refused", 2, 3]);
  });

  test("never runs one given up before its turn, and goes on to the next", async () => {
    const queued = readQueue(1);
    const first = Promise.withResolvers<string>();
    const [kept, givenUp] = [new AbortController(), new AbortController()];
    const started: string[] = [];
    const read = (name: string, answer: Promise<string>) => () => (started.push(name), answer);
    const answers = [queued(kept.signal, read("first", first.promise)), queued(givenUp.signal, read("given up", Promise.resolve("no"))).catch(() => "aborted"), queued(kept.signal, read("last", Promise.resolve("last")))];
    givenUp.abort();
    first.resolve("first");
    expect(await Promise.all(answers)).toEqual(["first", "aborted", "last"]);
    expect(started).toEqual(["first", "last"]);
  });
});
