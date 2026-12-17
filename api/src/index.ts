import { atlantisHistory, atlantisStandings, listTournaments } from "./atlantis.ts";
import { cacheHeaders, type Changes } from "./cache.ts";
import { calculate, refreshCubes } from "./calculator.ts";
import { names, parseFields, shapeResponse, type Fields, type Shape } from "./fields.ts";
import { allowOnly, ApiError, flag, json } from "./http.ts";
import { leaderboard, listBoards } from "./leaderboards.ts";
import { AREA_PARAMETERS, areaHistory, parseArea, parseListing, WIDE_KM, zonesNear, type Area } from "./nearby.ts";
import { PLAYER_PARAMETERS, playerProfile, searchPlayers } from "./players.ts";
import { describeSnapshot, newestSnapshots, RECORD_START, resolveWindow, type Newest } from "./snapshots.ts";
import { compareZones, findZone, parseZoneIds, zoneHistory } from "./zones.ts";

const DOCS = "https://znhstry.com/api/";
const DEFAULT_HISTORY_DAYS = 30;

export interface Env {
  DB: D1Database;
  RATE_LIMITER: RateLimit;
  WIDE_LIMITER: RateLimit;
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

async function searchAround({ db, params, key, newest, countAsWide }: Call, area: Area) {
  if (area.km > WIDE_KM) await countAsWide();
  const zone = await findZone(db, key);
  const latest = newest.latest.day;
  const window = area.days === null ? null : resolveWindow(params, latest, area.days);
  return { zone, window, described: { snapshot_id: latest, center_zone_id: zone.zone_id, radius: area.radius, unit: area.unit, window } };
}

async function nearby(call: Call) {
  const area = parseArea(call.params, null);
  const listing = parseListing(call.params);
  const { zone, window, described } = await searchAround(call, area);
  return { ...described, ...(await zonesNear(call.db, zone, area, listing, window)) };
}

async function nearbyHistory(call: Call) {
  const area = parseArea(call.params, DEFAULT_HISTORY_DAYS);
  const { zone, window, described } = await searchAround(call, area);
  return { ...described, ...(await areaHistory(call.db, zone, area, window!)) };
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
  { path: "/v1/zones/{id}/nearby", accepts: [...AREA_PARAMETERS, "sort", "order", "limit", "all"], rows: "zones", handle: nearby },
  { path: "/v1/zones/{id}/nearby/history", accepts: AREA_PARAMETERS, rows: "readings", handle: nearbyHistory },
  { path: "/v1/zones/{id}/history", accepts: ["daily", "days", "from", "to"], rows: "readings", handle: history },
  { path: "/v1/zones/compare", accepts: ["zone_ids", "days", "from", "to"], rows: "zones", handle: compare },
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

function findRoute(path: string): { route: Route; key: string } {
  for (const { route, pattern } of MATCHERS) {
    const match = pattern.exec(path);
    if (match) return { route, key: match[1] };
  }
  throw new ApiError(404, "not_found", `There is no ${path}. See ${DOCS}`);
}

async function count(limiter: RateLimit, caller: string, problem: string): Promise<void> {
  const { success } = await limiter.limit({ key: caller });
  if (!success) throw new ApiError(429, "rate_limited", `${problem}. Wait a minute and try again.`);
}

async function respond(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (path === "") return Response.redirect(DOCS, 302);
  if (request.method !== "GET" && request.method !== "HEAD") throw new ApiError(405, "method_not_allowed", "Use GET.");

  const caller = request.headers.get("cf-connecting-ip") ?? "unknown";
  await count(env.RATE_LIMITER, caller, "Too many requests");

  const { route, key } = findRoute(path);
  const params = url.searchParams;
  allowOnly(params, [...route.accepts, "fields"]);
  const fields = parseFields(params.get("fields"));
  const countAsWide = () => count(env.WIDE_LIMITER, caller, `Too many searches wider than ${WIDE_KM} km`);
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
      if (error instanceof ApiError) return json({ error: { code: error.code, message: error.message } }, error.status);
      console.error(error);
      return json({ error: { code: "internal", message: "Something went wrong on our side." } }, 500);
    }
  },
};
