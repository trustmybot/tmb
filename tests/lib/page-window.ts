// happy-dom's window in the test process, which every test file of a run shares. react-dom keeps the
// queueMicrotask it finds when it first loads, and happy-dom's runs nothing once its window is closed,
// so React would never draw again in that process: the process's own is put back before anything loads.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/** Registers happy-dom's window on the globals. Call it before loading a library that needs the window. */
export function openPageWindow(options?: Parameters<typeof GlobalRegistrator.register>[0]): void {
  const { queueMicrotask } = globalThis;
  GlobalRegistrator.register(options);
  globalThis.queueMicrotask = queueMicrotask;
}

/**
 * Removes happy-dom from the globals once the page's own work has stopped. Happy-dom's pending
 * timers and requests are aborted first: unregister takes `window` away before it closes the
 * window, so a task left pending would otherwise run without it. Callers unmount React and clear
 * their queries before this, so nothing schedules new work after it.
 *
 * It also removes IS_REACT_ACT_ENVIRONMENT, whoever set it and with or without a window open: left on,
 * React warns of every update outside act in the test files after this one.
 */
export async function closePageWindow(): Promise<void> {
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  if (!GlobalRegistrator.isRegistered) return;
  const happyDOM = (globalThis as unknown as { happyDOM?: { abort(): Promise<void> } }).happyDOM;
  await happyDOM?.abort();
  await GlobalRegistrator.unregister();
}
