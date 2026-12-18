/** How often what a route returns can change. */
export type Changes = "nightly" | "live" | "never";

const DAY_MS = 86_400_000;
/** When the nightly starts, the earliest a new day can appear. */
const NIGHTLY_MS = 45 * 60_000;
const SHORT_SECONDS = 60;
const LONG_SECONDS = 3_600;
const YEAR_SECONDS = 31_536_000;

/** Nightly data holds still from the moment yesterday is loaded until the next nightly starts. In between, new data may land any minute.
 * Never more than an hour, so a board that loads on a later retry, or a correction, is not hidden until tomorrow. */
function secondsUntilNightly(latest: string, now: number): number {
  const midnight = Math.floor(now / DAY_MS) * DAY_MS;
  const yesterday = new Date(midnight - DAY_MS).toISOString().slice(0, 10);
  const next = midnight + NIGHTLY_MS + (latest === yesterday ? DAY_MS : 0);
  return Math.min(LONG_SECONDS, Math.max(SHORT_SECONDS, Math.floor((next - now) / 1000)));
}

const kept = (edge: number, caller: number) => ({
  "cache-control": `public, max-age=${caller}`,
  "cloudflare-cdn-cache-control": `public, max-age=${edge}`,
});

/** Cloudflare's copy lasts as long as the answer stays true. Callers keep theirs briefly, because a deploy cannot clear those. */
export function cacheHeaders(changes: Changes, latest: string | null, now = Date.now()): Record<string, string> {
  if (changes === "never") return kept(YEAR_SECONDS, DAY_MS / 1000);
  return kept(changes === "live" ? SHORT_SECONDS : secondsUntilNightly(latest!, now), SHORT_SECONDS);
}
