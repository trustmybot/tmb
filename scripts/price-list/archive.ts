// The Wayback Machine's copies of a page: which ones there are, and the bytes one of them stored.
import type { Fetch } from "./sources.ts";

const ARCHIVE = "https://web.archive.org";
const TIMEOUT_MS = 90_000;
const RETRY_AFTER_MS = 10_000;

/** One stored copy of a page: `time` is when the archive took it, `link` gives its bytes as stored. */
export type Copy = { time: string; digest: string; link: string };

/** The archive has no usable bytes for this copy, and asking again would not change that. */
export class UnreadableCopy extends Error {}

export const isArchived = (source: string): boolean => source.startsWith(`${ARCHIVE}/`);

/** The copies of a page from one date to another ("YYYY-MM-DD", both included), at most one a day or an hour, oldest first. */
export async function listCopies(url: string, from: string, to: string, fetchArchived: Fetch, per: "day" | "hour" = "day"): Promise<Copy[]> {
  const compact = (date: string): string => date.replaceAll("-", "");
  const page = encodeURIComponent(url.replace(/^https?:\/\//, ""));
  const text = await fetchArchived(
    `${ARCHIVE}/cdx/search/cdx?url=${page}&from=${compact(from)}&to=${compact(to)}&fl=timestamp,statuscode,digest&filter=statuscode:200&collapse=timestamp:${per === "day" ? 8 : 10}`,
  );
  return text.split("\n").filter((line) => line.trim() !== "").map((line) => {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2}) 200 (\S+)$/.exec(line.trim());
    if (!m) throw new Error(`the archive's list of copies of ${url} has a line we do not know: "${line.slice(0, 80)}"`);
    const [, year, month, day, hour, minute, second, digest] = m;
    return { time: `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`, digest: digest!, link: `${ARCHIVE}/web/${line.trim().slice(0, 14)}id_/${url}` };
  });
}

/** Some copies hold the compressed bytes the site sent, without saying so. */
function textOf(bytes: Uint8Array<ArrayBuffer>, url: string): string {
  try {
    const plain = bytes[0] === 0x1f && bytes[1] === 0x8b ? Bun.gunzipSync(bytes) : bytes;
    return new TextDecoder("utf-8", { fatal: true }).decode(plain);
  } catch {
    throw new UnreadableCopy(`${url} is not text`);
  }
}

const takenAt = (link: string): string | undefined => /\/web\/(\d{14})id_\//.exec(link)?.[1];

/** Fetches from the archive as text, with one more try when it is busy or failing. */
export async function fetchArchived(url: string, get: (url: string, init: RequestInit) => Promise<Response> = fetch, retryAfterMs = RETRY_AFTER_MS): Promise<string> {
  const ask = (): Promise<Response> => get(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "tmb-price-list" } });
  const isBusy = (status: number): boolean => status === 429 || status >= 500;
  let res = await ask();
  if (isBusy(res.status)) {
    await res.body?.cancel();
    await Bun.sleep(retryAfterMs);
    res = await ask();
  }
  if (isBusy(res.status)) throw new Error(`${url} answered ${res.status} twice`);
  if (!res.ok) throw new UnreadableCopy(`${url} answered ${res.status}`);
  // The archive redirects to another copy when it cannot serve the one asked for: that is evidence for another time.
  // To the same copy it redirects when the page's address had a slash at its end.
  if (res.redirected && (takenAt(url) === undefined || takenAt(res.url) !== takenAt(url))) throw new UnreadableCopy(`${url} was answered with ${res.url}`);
  return textOf(new Uint8Array(await res.arrayBuffer()), url);
}
