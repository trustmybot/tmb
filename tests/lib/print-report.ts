// How a script a test runs in a process of its own hands its report over.

/**
 * Writes `report` as JSON to stdout, and resolves once all of it is written. A script awaits this before
 * `process.exit`, which drops what a slow reader has not taken from the pipe yet.
 */
export function printReport(report: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(report), (error) => (error ? reject(error) : resolve()));
  });
}
