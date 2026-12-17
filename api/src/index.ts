import { requireKey } from "./auth.ts";
import { calculate, refreshCubes } from "./calculator.ts";
import { ApiError, json, jsonObject, positiveInteger } from "./http.ts";
import { describeSnapshot, newestSnapshots, RECORD_START, resolveWindow } from "./snapshots.ts";
import { parseSearch, zonesNear } from "./nearby.ts";
import { compareZones, findZone, parseZoneIds, zoneHistory } from "./zones.ts";

export interface Env {
  DB: D1Database;
  RATE_LIMITER: RateLimit;
  API_KEY?: string;
}

interface Call {
  request: Request;
  db: D1Database;
  params: URLSearchParams;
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
  const zone = await findZone(call.db, zoneIdOf(call));
  const { latest } = await newestSnapshots(call.db);
  const window = resolveWindow(Object.fromEntries(call.params), latest.day, 30);
  return {
    zone_id: zone.zone_id,
    description: zone.description,
    ...window,
    ...(await zoneHistory(call.db, zone.zone_id, window)),
  };
}

async function compare({ request, db }: Call) {
  const body = await jsonObject(request);
  const zoneIds = parseZoneIds(body.zone_ids);
  const { latest } = await newestSnapshots(db);
  const window = resolveWindow(body, latest.day, 1);
  return { ...window, ...(await compareZones(db, zoneIds, window)) };
}

interface Route {
  method: "GET" | "POST";
  path: RegExp;
  handle: (call: Call) => unknown;
}

const ROUTES: Route[] = [
  { method: "GET", path: /^\/v1\/snapshots$/, handle: snapshots },
  { method: "GET", path: /^\/v1\/zones\/([^/]+)\/nearby$/, handle: nearby },
  { method: "GET", path: /^\/v1\/zones\/([^/]+)\/history$/, handle: history },
  { method: "POST", path: /^\/v1\/zones\/compare$/, handle: compare },
  { method: "GET", path: /^\/v1\/calculator$/, handle: ({ params }) => calculate(params) },
  { method: "GET", path: /^\/v1\/calculator\/cubes$/, handle: ({ params }) => refreshCubes(params) },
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
  return json(await route.handle({ request, db: env.DB, params: url.searchParams, id }));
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
