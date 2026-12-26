/** Runs at most `limit` reads at a time, the rest in the order asked; one whose signal is aborted before its turn never runs. */
export function readQueue(limit: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> => {
    if (running < limit) running += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      signal.throwIfAborted();
      return await read();
    } finally {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  };
}
