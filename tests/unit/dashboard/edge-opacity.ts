import { edgeOpacity } from "../../../src/dashboard/web/views/code/graphStyle.ts";

/** The opacity of `sharing` edges overlaid, each drawn at edgeOpacity(sharing). */
export function bundleOpacity(sharing: number): number {
  const n = Math.max(1, sharing);
  return 1 - Math.pow(1 - edgeOpacity(n), n);
}
