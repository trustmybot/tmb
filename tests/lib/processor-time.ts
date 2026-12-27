// The processor time a piece of work takes, for a test that proves code stays fast on a long text.

/**
 * The milliseconds of processor time, user and system, this process used while `work` ran. Unlike the
 * clock's, they leave out the time other programs held the processor, so a busy machine gives the same answer.
 */
export function processorMs(work: () => void): number {
  const before = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(before);
  return (user + system) / 1000;
}
