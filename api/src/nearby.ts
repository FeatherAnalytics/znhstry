import { badRequest, flag, listOf, oneOf, positiveInteger, rowLimit, sortOrder } from "./http.ts";
import { daysIn, endOf, type Window } from "./snapshots.ts";
import { activitySql, changesSql, CONTROL, describeActivity, describeState, FACTIONS, type ActivityRow, type ZoneRow } from "./zones.ts";

/** The most `all=true` returns. Past this a response outgrows what a Worker can hold in memory. */
const MAX_ALL = 50_000;
const MAX_RADIUS_KM = 2_000;
/** About 310 miles. Past this a search can read a million rows or more. */
export const WIDE_KM = 500;
/** A wide search over a longer window reads tens of millions and holds up everyone else. */
const WIDE_MAX_DAYS = 366;
const KM_PER_MILE = 1.609344;
const EARTH_RADIUS_KM = 6_371;
// The box must never be tighter than the circle it precedes, or edge zones vanish.
const BBOX_MARGIN = 1.05;

const totalOf = (suffix: string): string => `(${FACTIONS.map((faction) => faction + suffix).join(" + ")})`;

/** Bots in the zone now: everyone's, one faction's, or everyone's but one faction's. */
const PRESENT: Record<string, string> = {
  bots: totalOf(""),
  ...Object.fromEntries(FACTIONS.flatMap((f) => [[f, f], [`non_${f}`, `(${totalOf("")} - ${f})`]])),
};

const STATE_SORTS: Record<string, string> = {
  distance: "km",
  ...PRESENT,
  last_update: "updated_at",
};

const ACTIVITY_SORTS: Record<string, string> = {
  gained: totalOf("_net"),
  lost: `-${totalOf("_net")}`,
  changed: `${totalOf("_added")} + ${totalOf("_removed")}`,
  ...Object.fromEntries(FACTIONS.flatMap((f) => [[`${f}_gained`, `${f}_net`], [`${f}_lost`, `-${f}_net`]])),
};

const SORTS = { ...STATE_SORTS, ...ACTIVITY_SORTS };

type Unit = "km" | "mi";

interface Search {
  radius: number;
  unit: Unit;
  km: number;
  days: number | null;
  /** SQL conditions and ordering, built only from the fixed names above. */
  conditions: string[];
  orderBy: string;
  limit: number;
  all: boolean;
  daily: boolean;
}

function parseRadius(params: URLSearchParams): Pick<Search, "radius" | "unit" | "km"> {
  const unit = oneOf(params.get("unit") ?? "km", "unit", ["km", "mi"]);
  const raw = params.get("radius");
  const radius = raw ? Number(raw) : NaN;
  const km = unit === "mi" ? radius * KM_PER_MILE : radius;
  if (!(km > 0 && km <= MAX_RADIUS_KM)) {
    const max = unit === "mi" ? Math.floor(MAX_RADIUS_KM / KM_PER_MILE) : MAX_RADIUS_KM;
    throw badRequest("invalid_parameter", `radius must be above 0 and at most ${max} ${unit}.`);
  }
  return { radius, unit, km };
}

function movementConditions(params: URLSearchParams): string[] {
  return (["changed", "gained", "lost"] as const).flatMap((name) => {
    const raw = params.get(name);
    if (raw === null) return [];
    // Net for gained and lost; changed also counts bots that came and went.
    const moved = (faction: string) =>
      ({ changed: `${faction}_added + ${faction}_removed > 0`, gained: `${faction}_net > 0`, lost: `${faction}_net < 0` })[name];
    if (raw === "any") return [`(${FACTIONS.map(moved).join(" OR ")})`];
    if (raw === "total") return [`${ACTIVITY_SORTS[name]} > 0`];
    return listOf(raw, `${name} (any, total, or a comma-separated list)`, FACTIONS).map(moved);
  });
}

export const SEARCH_PARAMETERS = ["radius", "unit", "control", "has", "held", "days", "daily", "changed", "gained", "lost", "sort", "order", "limit", "all"];

/** Held at any moment of the window: has it now, or had it going into some update in the window. */
function heldCondition(raw: string): string {
  const faction = oneOf(raw, "held", FACTIONS);
  return `(control = ${CONTROL.indexOf(faction)} OR ${faction}_held > 0)`;
}

export function parseSearch(params: URLSearchParams): Search {
  const days = params.has("days") ? positiveInteger(params.get("days"), "days", 36_500) : null;
  const held = params.get("held");
  const overWindow = [...movementConditions(params), ...(held === null ? [] : [heldCondition(held)])];
  const daily = flag(params, "daily");
  const sort = oneOf(params.get("sort") ?? "distance", "sort", Object.keys(SORTS));
  if (days === null && (overWindow.length > 0 || daily || sort in ACTIVITY_SORTS)) {
    throw badRequest("invalid_parameter", "Add days: held, daily, and gains, losses and changes need a window to look over.");
  }
  const area = parseRadius(params);
  if (days !== null && days > WIDE_MAX_DAYS && area.km > WIDE_KM) {
    throw badRequest("invalid_parameter", `Past ${WIDE_KM} km, days can be at most ${WIDE_MAX_DAYS}.`);
  }
  const order = sortOrder(params, sort === "distance" ? "asc" : "desc");
  const control = params.get("control");
  const has = params.get("has");
  return {
    ...area,
    days,
    daily,
    conditions: [
      ...overWindow,
      ...(has === null ? [] : [`${PRESENT[oneOf(has, "has", Object.keys(PRESENT))]} > 0`]),
      ...(control === null ? [] : [`control = ${CONTROL.indexOf(oneOf(control, "control", CONTROL))}`]),
    ],
    orderBy: `${SORTS[sort]} ${order} NULLS LAST, km, zone_id`,
    ...rowLimit(params, MAX_ALL),
  };
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;
const degrees = (angle: number): number => (angle * 180) / Math.PI;

/** Longitude ranges covering the circle: two when it crosses the antimeridian, everything when it reaches a pole. */
function longitudeRanges(center: ZoneRow, angle: number): [number, number][] {
  if (Math.abs(center.latitude) + degrees(angle) >= 90) return [[-180, 180]];
  const half = degrees(Math.asin(Math.sin(angle) / Math.cos(radians(center.latitude))));
  const west = center.longitude - half;
  const east = center.longitude + half;
  if (west < -180) return [[-180, east], [west + 360, 180]];
  if (east > 180) return [[west, 180], [-180, east - 360]];
  return [[west, east]];
}

function latitudeBands(center: ZoneRow, angle: number): number[] {
  const first = Math.floor(center.latitude - degrees(angle));
  const last = Math.floor(center.latitude + degrees(angle));
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

const DISTANCE_KM = `2 * ${EARTH_RADIUS_KM} * asin(min(1, sqrt(
  pow(sin(radians(z.latitude - ?5) / 2), 2) +
  cos(radians(?5)) * cos(radians(z.latitude)) * pow(sin(radians(z.longitude - ?6) / 2), 2))))`;

// CROSS JOIN fixes the join order, so each band and range is one seek into zones_by_place.
const matchedCte = ({ days, conditions }: Search): string => `
  WITH near AS MATERIALIZED (
    SELECT * FROM (
      SELECT z.*, ${DISTANCE_KM} AS km
      FROM json_each(?3) band
      CROSS JOIN json_each(?4) lon
      CROSS JOIN zones z ON z.lat_band = band.value
        AND z.longitude BETWEEN lon.value ->> 0 AND lon.value ->> 1
    ) WHERE km <= ?7
  )
  ${days === null ? "" : `
  , changes AS MATERIALIZED (${changesSql("SELECT zone_id FROM near WHERE updated_at >= ?1")})
  , activity AS (${activitySql("changes")})`}
  , matched AS MATERIALIZED (
    SELECT * FROM near ${days === null ? "" : "LEFT JOIN activity USING (zone_id)"}
    WHERE TRUE ${conditions.map((condition) => `AND ${condition}`).join(" ")}
  )`;

const TOTALS = FACTIONS.map((faction) => `sum(${faction}) AS total_${faction}`).join(", ");

const listSql = (search: Search): string => `${matchedCte(search)}
  SELECT * FROM matched CROSS JOIN (SELECT count(*) AS matching, ${TOTALS} FROM matched)
  ORDER BY ${search.orderBy} LIMIT ?8`;

// D1 binds every number as a float, so without the cast the division keeps its fraction.
const dailyChangeSql = (search: Search): string => `${matchedCte(search)}
  SELECT (observed_at - CAST(?1 AS INTEGER)) / 86400 AS day, count(*) AS updates, sum(swarm_change) AS swarm,
    sum(faceless_change) AS faceless, sum(legion_change) AS legion
  FROM changes WHERE zone_id IN (SELECT zone_id FROM matched) GROUP BY day`;

type Counts = Record<(typeof FACTIONS)[number], number>;
type DailyChange = Counts & { day: number; updates: number };
type FoundRow = ZoneRow & ActivityRow & Record<`total_${keyof Counts}`, number> & { km: number; matching: number };

/** Each day's closing totals. Today's less every change is where the window opened, so only zones that moved need reading. */
function dailyTotals(now: Counts, changes: DailyChange[], window: Window) {
  const running = { ...now };
  for (const change of changes) for (const faction of FACTIONS) running[faction] -= change[faction];
  const byDay = new Map(changes.map((change) => [change.day, change]));
  return daysIn(window).map((date, day) => {
    const change = byDay.get(day);
    for (const faction of FACTIONS) running[faction] += change?.[faction] ?? 0;
    return { date, ...running, updates: change?.updates ?? 0 };
  });
}

export async function zonesNear(db: D1Database, center: ZoneRow, search: Search, window: Window | null) {
  const angle = (search.km * BBOX_MARGIN) / EARTH_RADIUS_KM;
  const where = [
    window ? endOf(window.from) : 0,
    window ? endOf(window.to) : 0,
    JSON.stringify(latitudeBands(center, angle)),
    JSON.stringify(longitudeRanges(center, angle)),
    center.latitude,
    center.longitude,
    search.km,
  ];
  const [list, changes] = await db.batch([
    db.prepare(listSql(search)).bind(...where, search.limit),
    ...(search.daily ? [db.prepare(dailyChangeSql(search)).bind(...where)] : []),
  ]);
  const results = list.results as FoundRow[];
  const matching = results[0]?.matching ?? 0;
  if (search.all && matching > MAX_ALL) {
    throw badRequest("too_many_zones", `${matching} zones match and all=true returns at most ${MAX_ALL}. Use a smaller radius or add a filter.`);
  }
  const totals: Counts = {
    swarm: results[0]?.total_swarm ?? 0,
    faceless: results[0]?.total_faceless ?? 0,
    legion: results[0]?.total_legion ?? 0,
  };
  return {
    matching_zones: matching,
    returned_zones: results.length,
    totals,
    ...(search.daily && window && { daily: dailyTotals(totals, changes.results as DailyChange[], window) }),
    zones: results.map((zone) => ({
      zone_id: zone.zone_id,
      description: zone.description,
      country_id: zone.country_id,
      region_id: zone.region_id,
      latitude: zone.latitude,
      longitude: zone.longitude,
      distance: Number((search.unit === "mi" ? zone.km / KM_PER_MILE : zone.km).toFixed(3)),
      ...describeState(zone),
      ...(window && { activity: describeActivity(zone) }),
    })),
  };
}
