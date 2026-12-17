import { requireKey } from "./auth.ts";
import { ATLANTIS_PARAMETERS, atlantisStandings, atlantisHistory, HISTORY_PARAMETERS, listTournaments } from "./atlantis.ts";
import { calculate, refreshCubes } from "./calculator.ts";
import { names, parseFields, shapeResponse, type Fields, type Shape } from "./fields.ts";
import { allowOnly, ApiError, flag, json, jsonObject, positiveInteger, type Row } from "./http.ts";
import { leaderboard, LEADERBOARD_PARAMETERS, listBoards } from "./leaderboards.ts";
import { PLAYER_PARAMETERS, playerProfile, searchPlayers } from "./players.ts";
import { describeSnapshot, newestSnapshots, RECORD_START, resolveWindow } from "./snapshots.ts";
import { parseSearch, SEARCH_PARAMETERS, zonesNear } from "./nearby.ts";
import { compareZones, findZone, parseZoneIds, zoneHistory } from "./zones.ts";

export interface Env {
  DB: D1Database;
  RATE_LIMITER: RateLimit;
  API_KEY?: string;
}

interface Call {
  db: D1Database;
  params: URLSearchParams;
  body: Row;
  fields: Fields;
  id: string | undefined;
}

const zoneIdOf = (call: Call): number => positiveInteger(call.id, "The zone ID", Number.MAX_SAFE_INTEGER);

async function snapshots({ db }: Call) {
  const { latest, previous } = await newestSnapshots(db);
  return { latest: describeSnapshot(latest), previous: describeSnapshot(previous), earliest_id: RECORD_START };
}

async function nearby(call: Call) {
  const search = parseSearch(call.params);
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

interface Route extends Shape {
  method: "GET" | "POST";
  path: RegExp;
  /** Every query parameter or body field it reads besides `fields`; anything else is refused. */
  accepts: readonly string[];
  handle: (call: Call) => object | Promise<object>;
}

const ROUTES: Route[] = [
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

async function respond(request: Request, env: Env): Promise<Response> {
  await requireKey(request, env.API_KEY);
  // One key today, so one shared bucket.
  const { success } = await env.RATE_LIMITER.limit({ key: "api" });
  if (!success) throw new ApiError(429, "rate_limited", "Too many requests. Wait a minute and try again.");

  const url = new URL(request.url);
  const route = ROUTES.find((candidate) => candidate.path.test(url.pathname));
  if (!route) throw new ApiError(404, "not_found", `There is no ${url.pathname}.`);
  if (route.method !== request.method) throw new ApiError(405, "method_not_allowed", `Use ${route.method}.`);
  const id = route.path.exec(url.pathname)?.[1];
  const body = request.method === "POST" ? await jsonObject(request) : {};
  allowOnly([...url.searchParams.keys(), ...Object.keys(body)], [...route.accepts, "fields"]);
  const fields = parseFields(url.searchParams.get("fields") ?? body.fields);
  const result = await route.handle({ db: env.DB, params: url.searchParams, body, fields, id });
  return json(shapeResponse(result as Row, fields, route));
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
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
