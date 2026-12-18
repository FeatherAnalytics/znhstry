import { atlantisHistory, atlantisStandings, listTournaments } from "./atlantis.ts";
import { cacheHeaders, type Changes } from "./cache.ts";
import { calculate, refreshCubes } from "./calculator.ts";
import { names, parseFields, shapeResponse, type Fields, type Shape } from "./fields.ts";
import { allowOnly, ApiError, badRequest, flag, json } from "./http.ts";
import { leaderboard, listBoards } from "./leaderboards.ts";
import { AREA_PARAMETERS, areaHistory, LISTING_PARAMETERS, parseArea, parseCenter, parseListing, zonesNear, type Area, type Center } from "./nearby.ts";
import { PLAYER_PARAMETERS, playerProfile, searchPlayers } from "./players.ts";
import { describeSnapshot, newestSnapshots, RECORD_START, resolveWindow, type Newest } from "./snapshots.ts";
import { compareZones, describeState, describeZone, findZone, parseZoneIds, zoneHistory, type ZoneRow } from "./zones.ts";

const DOCS = "https://znhstry.com/api/";
const DEFAULT_HISTORY_DAYS = 30;

export interface Env {
  DB: D1Database;
  RATE_LIMITER: RateLimit;
  WIDE_LIMITER: RateLimit;
  SHARED_WIDE_LIMITER: RateLimit;
}

interface Call {
  db: D1Database;
  params: URLSearchParams;
  fields: Fields;
  /** The part of the path its route names, such as a zone ID. */
  key: string;
  /** The newest days, for routes that change nightly. */
  newest: Newest;
  /** Counts this request against the caller's smaller allowance for searches that read much of the database. */
  countAsWide: () => Promise<void>;
}

const snapshots = ({ newest }: Call) => ({
  latest: describeSnapshot(newest.latest),
  previous: describeSnapshot(newest.previous),
  earliest_id: RECORD_START,
});

const zone = async ({ db, key, newest }: Call) => {
  const found = await findZone(db, key);
  return { snapshot_id: newest.latest.day, ...describeZone(found), ...describeState(found) };
};

/** Counts a wide search before the search itself runs, and says what was searched. */
async function openSearch({ params, newest, countAsWide }: Call, area: Area, center: Center | ZoneRow) {
  if (area.wide) await countAsWide();
  const latest = newest.latest.day;
  const window = area.days === null ? null : resolveWindow(params, latest, area.days);
  const described = {
    snapshot_id: latest,
    ...("zone_id" in center && { center_zone_id: center.zone_id }),
    center: { latitude: center.latitude, longitude: center.longitude },
    radius: area.radius,
    unit: area.unit,
    window,
  };
  return { window, described };
}

async function nearby(call: Call, center: Center | ZoneRow) {
  const area = parseArea(call.params, null);
  const listing = parseListing(call.params);
  const { window, described } = await openSearch(call, area, center);
  return { ...described, ...(await zonesNear(call.db, center, area, listing, window)) };
}

async function nearbyHistory(call: Call) {
  const area = parseArea(call.params, DEFAULT_HISTORY_DAYS);
  const center = await findZone(call.db, call.key);
  const { window, described } = await openSearch(call, area, center);
  return { ...described, ...(await areaHistory(call.db, center, area, window!)) };
}

async function history({ db, params, key, newest }: Call) {
  const daily = flag(params, "daily");
  const window = resolveWindow(params, newest.latest.day, DEFAULT_HISTORY_DAYS);
  return zoneHistory(db, await findZone(db, key), window, daily);
}

const compare = ({ db, params, newest }: Call) =>
  compareZones(db, parseZoneIds(params.get("zone_ids")), resolveWindow(params, newest.latest.day, 1));

interface Route extends Shape {
  path: string;
  /** Every parameter it reads besides `fields`; anything else is refused. */
  accepts: readonly string[];
  /** Nightly unless it says otherwise. */
  changes?: Changes;
  handle: (call: Call) => object | Promise<object>;
}

export const ROUTES: Route[] = [
  { path: "/v1/snapshots", accepts: [], handle: snapshots },
  { path: "/v1/zones/nearby", accepts: ["lat", "lon", ...AREA_PARAMETERS, ...LISTING_PARAMETERS], rows: "zones", handle: (call) => nearby(call, parseCenter(call.params)) },
  { path: "/v1/zones/compare", accepts: ["zone_ids", "days", "from", "to"], rows: "zones", handle: compare },
  // After the two fixed names above, which it would otherwise take for IDs.
  { path: "/v1/zones/{id}", accepts: [], handle: zone },
  {
    path: "/v1/zones/{id}/nearby",
    accepts: [...AREA_PARAMETERS, ...LISTING_PARAMETERS],
    rows: "zones",
    handle: async (call) => nearby(call, await findZone(call.db, call.key)),
  },
  { path: "/v1/zones/{id}/nearby/history", accepts: AREA_PARAMETERS, rows: "readings", handle: nearbyHistory },
  { path: "/v1/zones/{id}/history", accepts: ["daily", "days", "from", "to"], rows: "readings", handle: history },
  {
    path: "/v1/players",
    accepts: PLAYER_PARAMETERS,
    rows: "players",
    onRequest: ["medals"],
    handle: ({ db, params, fields }) => searchPlayers(db, params, names(fields, "medals")),
  },
  { path: "/v1/players/{name}", accepts: [], onRequest: ["medals"], handle: ({ db, key }) => playerProfile(db, key) },
  { path: "/v1/leaderboards", accepts: [], rows: "boards", handle: ({ db }) => listBoards(db) },
  {
    path: "/v1/leaderboards/{board}",
    accepts: ["date", "days", "faction", "sort", "order", "limit", "all"],
    rows: "players",
    handle: ({ db, key, params }) => leaderboard(db, key, params),
  },
  { path: "/v1/atlantis", accepts: ["month", "minutes"], changes: "live", rows: "zones", handle: ({ db, params }) => atlantisStandings(db, params) },
  {
    path: "/v1/atlantis/history",
    accepts: ["month", "zone", "every", "limit", "all"],
    changes: "live",
    rows: "readings",
    handle: ({ db, params }) => atlantisHistory(db, params),
  },
  { path: "/v1/atlantis/tournaments", accepts: [], changes: "live", rows: "tournaments", handle: ({ db }) => listTournaments(db) },
  { path: "/v1/calculator", accepts: ["formation", "launches"], changes: "never", handle: ({ params }) => calculate(params) },
  { path: "/v1/calculator/cubes", accepts: ["nanobot_refreshes", "energy_refreshes"], changes: "never", handle: ({ params }) => refreshCubes(params) },
];

const MATCHERS = ROUTES.map((route) => ({ route, pattern: new RegExp(`^${route.path.replace(/\{\w+\}/, "([^/]+)")}$`) }));

function decodeKey(raw: string | undefined): string {
  try {
    return decodeURIComponent(raw ?? "");
  } catch {
    throw badRequest("The address has a % that is not followed by two hex digits.");
  }
}

function findRoute(path: string): { route: Route; key: string } {
  for (const { route, pattern } of MATCHERS) {
    const match = pattern.exec(path);
    if (match) return { route, key: decodeKey(match[1]) };
  }
  throw new ApiError(404, "not_found", `There is no ${path}. See ${DOCS}`);
}

async function count(limiter: RateLimit, caller: string, problem: string): Promise<void> {
  const { success } = await limiter.limit({ key: caller });
  if (!success) throw new ApiError(429, "rate_limited", `${problem}. Wait a minute and try again.`, { "retry-after": "60" });
}

async function respond(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (path === "") return Response.redirect(DOCS, 302);
  if (request.method !== "GET" && request.method !== "HEAD") throw new ApiError(405, "method_not_allowed", "Use GET.", { allow: "GET, HEAD" });

  const caller = request.headers.get("cf-connecting-ip") ?? "unknown";
  await count(env.RATE_LIMITER, caller, "Too many requests");

  const { route, key } = findRoute(path);
  const params = url.searchParams;
  allowOnly(params, [...route.accepts, "fields"]);
  const fields = parseFields(params.get("fields"));
  const countAsWide = async () => {
    await count(env.WIDE_LIMITER, caller, "Too many wide searches");
    // One key for everyone: D1 has no spending cap, and many addresses each within their own allowance still add up.
    await count(env.SHARED_WIDE_LIMITER, "everyone", "The API is busy with wide searches");
  };
  const { changes = "nightly" } = route;
  // Before the data, never alongside it: read after, a day that landed in between would keep an old answer until tomorrow.
  const newest = changes === "nightly" ? await newestSnapshots(env.DB) : null;
  const result = await route.handle({ db: env.DB, params, fields, key, newest: newest!, countAsWide });
  return json(shapeResponse(result, fields, route), 200, cacheHeaders(changes, newest && newest.latest.day));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await respond(request, env);
    } catch (error) {
      if (error instanceof ApiError) {
        return json({ error: { code: error.code, message: error.message } }, error.status, { "cache-control": "no-store", ...error.headers });
      }
      console.error(error);
      return json({ error: { code: "internal", message: "Something went wrong on our side." } }, 500);
    }
  },
};
