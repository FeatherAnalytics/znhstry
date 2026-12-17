import { badRequest, positiveInteger } from "./http.ts";
import { endOf, type Window } from "./snapshots.ts";
import { activitySql, CONTROL, describeActivity, describeState, type ActivityRow, type ZoneRow } from "./zones.ts";

const DEFAULT_LIMIT = 100;
/** The most `all=true` returns. Past this a response outgrows what a Worker can hold in memory. */
const MAX_ALL = 50_000;
const MAX_RADIUS_KM = 2_000;
const KM_PER_MILE = 1.609344;
const EARTH_RADIUS_KM = 6_371;
// The box must never be tighter than the circle it precedes, or edge zones vanish.
const BBOX_MARGIN = 1.05;

const FACTIONS = ["legion", "swarm", "faceless"] as const;
const totalOf = (suffix: string): string => `(${FACTIONS.map((faction) => faction + suffix).join(" + ")})`;

const STATE_SORTS: Record<string, string> = {
  distance: "km",
  bots: totalOf(""),
  legion: "legion",
  swarm: "swarm",
  faceless: "faceless",
  last_update: "updated_at",
};

const ACTIVITY_SORTS: Record<string, string> = {
  gained: totalOf("_net"),
  lost: `-${totalOf("_net")}`,
  changed: `${totalOf("_added")} + ${totalOf("_removed")}`,
  ...Object.fromEntries(FACTIONS.flatMap((f) => [[`${f}_gained`, `${f}_net`], [`${f}_lost`, `-${f}_net`]])),
};

type Unit = "km" | "mi";

interface Search {
  radius: number;
  unit: Unit;
  km: number;
  days: number | null;
  /** SQL conditions and ordering, built only from the fixed names above. */
  conditions: string[];
  orderBy: string;
  all: boolean;
  limit: number;
}

function oneOf<T extends string>(raw: string, name: string, allowed: readonly T[]): T {
  const match = allowed.find((value) => value === raw);
  if (match === undefined) throw badRequest("invalid_parameter", `${name} must be one of: ${allowed.join(", ")}.`);
  return match;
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
    return raw.split(",").map((faction) => moved(oneOf(faction, `${name} (any, total, or a comma-separated list)`, FACTIONS)));
  });
}

const PARAMETERS = new Set(["radius", "unit", "control", "days", "changed", "gained", "lost", "sort", "order", "limit", "all"]);

export function parseSearch(params: URLSearchParams): Search {
  // A misspelled filter would otherwise return unfiltered zones that look like an answer.
  const unknown = [...params.keys()].find((name) => !PARAMETERS.has(name));
  if (unknown) throw badRequest("invalid_parameter", `There is no ${unknown} parameter. Use: ${[...PARAMETERS].join(", ")}.`);

  const days = params.has("days") ? positiveInteger(params.get("days"), "days", 36_500) : null;
  const movement = movementConditions(params);
  const sort = oneOf(params.get("sort") ?? "distance", "sort", Object.keys({ ...STATE_SORTS, ...ACTIVITY_SORTS }));
  if (days === null && (movement.length > 0 || sort in ACTIVITY_SORTS)) {
    throw badRequest("invalid_parameter", "Add days: gains, losses and changes need a window to be counted over.");
  }
  const order = oneOf(params.get("order") ?? (sort === "distance" ? "asc" : "desc"), "order", ["asc", "desc"]);
  const control = params.get("control");
  const all = oneOf(params.get("all") ?? "false", "all", ["true", "false"]) === "true";
  if (all && params.has("limit")) throw badRequest("invalid_parameter", "Send limit or all, not both.");
  return {
    ...parseRadius(params),
    days,
    conditions: [...movement, ...(control === null ? [] : [`control = ${CONTROL.indexOf(oneOf(control, "control", CONTROL))}`])],
    orderBy: `${{ ...STATE_SORTS, ...ACTIVITY_SORTS }[sort]} ${order} NULLS LAST, km, zone_id`,
    all,
    limit: all ? MAX_ALL : positiveInteger(params.get("limit") ?? DEFAULT_LIMIT, "limit", MAX_ALL),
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
const searchSql = ({ days, conditions, orderBy }: Search): string => `
  WITH near AS MATERIALIZED (
    SELECT * FROM (
      SELECT z.*, ${DISTANCE_KM} AS km
      FROM json_each(?3) band
      CROSS JOIN json_each(?4) lon
      CROSS JOIN zones z ON z.lat_band = band.value
        AND z.longitude BETWEEN lon.value ->> 0 AND lon.value ->> 1
    ) WHERE km <= ?7
  )
  ${days === null ? "" : `, activity AS (${activitySql("SELECT zone_id FROM near WHERE updated_at >= ?1")})`}
  SELECT *, count(*) OVER () AS matching
  FROM near ${days === null ? "" : "LEFT JOIN activity USING (zone_id)"}
  WHERE TRUE ${conditions.map((condition) => `AND ${condition}`).join(" ")}
  ORDER BY ${orderBy} LIMIT ?8`;

type FoundRow = ZoneRow & ActivityRow & { km: number; matching: number };

export async function zonesNear(db: D1Database, center: ZoneRow, search: Search, window: Window | null) {
  const angle = (search.km * BBOX_MARGIN) / EARTH_RADIUS_KM;
  const { results } = await db
    .prepare(searchSql(search))
    .bind(
      window ? endOf(window.from) : 0,
      window ? endOf(window.to) : 0,
      JSON.stringify(latitudeBands(center, angle)),
      JSON.stringify(longitudeRanges(center, angle)),
      center.latitude,
      center.longitude,
      search.km,
      search.limit,
    )
    .all<FoundRow>();
  const matching = results[0]?.matching ?? 0;
  if (search.all && matching > MAX_ALL) {
    throw badRequest("too_many_zones", `${matching} zones match and all=true returns at most ${MAX_ALL}. Use a smaller radius or add a filter.`);
  }
  return {
    matching_zones: matching,
    returned_zones: results.length,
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
