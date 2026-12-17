import { ATLANTIS_PARAMETERS, atlantisStandings, atlantisHistory, HISTORY_PARAMETERS, listTournaments } from "./atlantis.ts";
import { calculate, refreshCubes } from "./calculator.ts";
import { names, parseFields, shapeResponse, type Fields, type Shape } from "./fields.ts";
import { allowOnly, ApiError, CORS, flag, json, jsonObject, positiveInteger, type Row } from "./http.ts";
import { leaderboard, LEADERBOARD_PARAMETERS, listBoards } from "./leaderboards.ts";
import { PLAYER_PARAMETERS, playerProfile, searchPlayers } from "./players.ts";
import { describeSnapshot, newestSnapshots, RECORD_START, resolveWindow } from "./snapshots.ts";
import { parseSearch, SEARCH_PARAMETERS, WIDE_KM, zonesNear } from "./nearby.ts";
import { compareZones, findZone, parseZoneIds, zoneHistory } from "./zones.ts";

export interface Env {
  DB: D1Database;
  RATE_LIMITER: RateLimit;
  WIDE_LIMITER: RateLimit;
}

interface Call {
  db: D1Database;
  params: URLSearchParams;
  body: Row;
  fields: Fields;
  id: string | undefined;
  /** Counts this request against the caller's smaller allowance for searches that read much of the database. */
  countAsWide: () => Promise<void>;
}

const zoneIdOf = (call: Call): number => positiveInteger(call.id, "The zone ID", Number.MAX_SAFE_INTEGER);

async function snapshots({ db }: Call) {
  const { latest, previous } = await newestSnapshots(db);
  return { latest: describeSnapshot(latest), previous: describeSnapshot(previous), earliest_id: RECORD_START };
}

async function nearby(call: Call) {
  const search = parseSearch(call.params);
  if (search.km > WIDE_KM) await call.countAsWide();
  const center = await findZone(call.db, zoneIdOf(call));
  const { latest } = await newestSnapshots(call.db);
  const window = search.days === null ? null : resolveWindow({ days: search.days }, latest.day, search.days);
  return {
    snapshot_id: latest.day,
    center_zone_id: center.zone_id,
    radius: search.radius,
    unit: search.unit,
    window,
    ...(await zonesNear(call.db, center, search, window)),
  };
}

async function history(call: Call) {
  const daily = flag(call.params, "daily");
  const zone = await findZone(call.db, zoneIdOf(call));
  const { latest } = await newestSnapshots(call.db);
  const window = resolveWindow(Object.fromEntries(call.params), latest.day, 30);
  return {
    zone_id: zone.zone_id,
    description: zone.description,
    ...window,
    ...(await zoneHistory(call.db, zone.zone_id, window, daily)),
  };
}

async function compare({ body, db }: Call) {
  const zoneIds = parseZoneIds(body.zone_ids);
  const { latest } = await newestSnapshots(db);
  const window = resolveWindow(body, latest.day, 1);
  return { ...window, ...(await compareZones(db, zoneIds, window)) };
}

export interface Route extends Shape {
  method: "GET" | "POST";
  path: RegExp;
  /** Every query parameter or body field it reads besides `fields`; anything else is refused. */
  accepts: readonly string[];
  handle: (call: Call) => object | Promise<object>;
}

export const ROUTES: Route[] = [
  { method: "GET", path: /^\/v1\/snapshots$/, accepts: [], handle: snapshots },
  { method: "GET", path: /^\/v1\/zones\/([^/]+)\/nearby$/, accepts: SEARCH_PARAMETERS, rows: ["zones"], handle: nearby },
  { method: "GET", path: /^\/v1\/zones\/([^/]+)\/history$/, accepts: ["from", "to", "days", "daily"], rows: ["updates", "daily"], handle: history },
  { method: "POST", path: /^\/v1\/zones\/compare$/, accepts: ["zone_ids", "from", "to", "days"], rows: ["zones"], handle: compare },
  {
    method: "GET",
    path: /^\/v1\/players$/,
    accepts: PLAYER_PARAMETERS,
    rows: ["players"],
    onRequest: ["medals"],
    handle: ({ db, params, fields }) => searchPlayers(db, params, names(fields, "medals")),
  },
  { method: "GET", path: /^\/v1\/players\/([^/]+)$/, accepts: [], onRequest: ["medals"], handle: ({ db, id }) => playerProfile(db, id!) },
  { method: "GET", path: /^\/v1\/leaderboards$/, accepts: [], rows: ["boards"], handle: ({ db }) => listBoards(db) },
  {
    method: "GET",
    path: /^\/v1\/leaderboards\/([^/]+)$/,
    accepts: LEADERBOARD_PARAMETERS,
    rows: ["players"],
    handle: ({ db, id, params }) => leaderboard(db, id!, params),
  },
  {
    method: "GET",
    path: /^\/v1\/atlantis$/,
    accepts: ATLANTIS_PARAMETERS,
    rows: ["zones"],
    handle: ({ db, params }) => atlantisStandings(db, params),
  },
  {
    method: "GET",
    path: /^\/v1\/atlantis\/history$/,
    accepts: HISTORY_PARAMETERS,
    rows: ["readings"],
    handle: ({ db, params }) => atlantisHistory(db, params),
  },
  { method: "GET", path: /^\/v1\/atlantis\/tournaments$/, accepts: [], rows: ["tournaments"], handle: ({ db }) => listTournaments(db) },
  { method: "GET", path: /^\/v1\/calculator$/, accepts: ["formation", "launches"], handle: ({ params }) => calculate(params) },
  { method: "GET", path: /^\/v1\/calculator\/cubes$/, accepts: ["nanobot_refreshes", "energy_refreshes"], handle: ({ params }) => refreshCubes(params) },
];

async function count(limiter: RateLimit, caller: string, problem: string): Promise<void> {
  const { success } = await limiter.limit({ key: caller });
  if (!success) throw new ApiError(429, "rate_limited", `${problem}. Wait a minute and try again.`);
}

async function respond(request: Request, env: Env): Promise<Response> {
  const caller = request.headers.get("cf-connecting-ip") ?? "unknown";
  await count(env.RATE_LIMITER, caller, "Too many requests");

  const url = new URL(request.url);
  const route = ROUTES.find((candidate) => candidate.path.test(url.pathname));
  if (!route) throw new ApiError(404, "not_found", `There is no ${url.pathname}.`);
  if (route.method !== request.method) throw new ApiError(405, "method_not_allowed", `Use ${route.method}.`);
  const id = route.path.exec(url.pathname)?.[1];
  const body = request.method === "POST" ? await jsonObject(request) : {};
  allowOnly([...url.searchParams.keys(), ...Object.keys(body)], [...route.accepts, "fields"]);
  const countAsWide = () => count(env.WIDE_LIMITER, caller, `Too many searches wider than ${WIDE_KM} km`);
  const fields = parseFields(url.searchParams.get("fields") ?? body.fields);
  const result = await route.handle({ db: env.DB, params: url.searchParams, body, fields, id, countAsWide });
  // Short, because a tournament moves every five minutes and a poller is waiting for a new snapshot.
  const cacheControl = request.method === "GET" ? "public, max-age=60" : "no-store";
  return json(shapeResponse(result as Row, fields, route), 200, { "cache-control": cacheControl });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      return await respond(request, env);
    } catch (error) {
      if (error instanceof ApiError) {
        return json({ error: { code: error.code, message: error.message } }, error.status);
      }
      console.error(error);
      return json({ error: { code: "internal", message: "Something went wrong on our side." } }, 500);
    }
  },
};
