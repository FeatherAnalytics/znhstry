import { CONTROL, factionColumns, FACTIONS, perFaction, type Counts } from "./factions.ts";
import { badRequest, decimal, listOf, oneOf, optionalNumber, optionalOne, rowLimit, sortOrder } from "./http.ts";
import { daysIn, endOf, MAX_DAYS, type Window } from "./snapshots.ts";
import { activitySql, changesSql, describeActivity, describeState, describeZone, type ActivityRow, type ZoneRow } from "./zones.ts";

/** The most `all=true` returns. Past this a response outgrows what a Worker can hold in memory. */
const MAX_ALL = 50_000;
const MAX_RADIUS_KM = 2_000;
/** About 310 miles. Past this a search can read a million rows or more. */
const WIDE_KM = 500;
/** About 62 miles. A search that also looks over a window reads every update in it, so it is wide from here:
 * 500 km of Europe over the whole record read 16 million rows. */
const WINDOWED_WIDE_KM = 100;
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

const ACTIVITY_SORTS: Record<string, string> = {
  gained: totalOf("_net"),
  lost: `-${totalOf("_net")}`,
  changed: `${totalOf("_added")} + ${totalOf("_removed")}`,
  ...Object.fromEntries(FACTIONS.flatMap((f) => [[`${f}_gained`, `${f}_net`], [`${f}_lost`, `-${f}_net`]])),
};

const SORTS: Record<string, string> = { distance: "km", ...PRESENT, last_update_at: "updated_at", ...ACTIVITY_SORTS };

/** Net for gained and lost; changed also counts bots that came and went. */
const MOVEMENTS = {
  changed: (faction: string) => `${faction}_added + ${faction}_removed > 0`,
  gained: (faction: string) => `${faction}_net > 0`,
  lost: (faction: string) => `${faction}_net < 0`,
};

/** Which zones a search is about. SQL conditions are built only from the fixed names above. */
export interface Area {
  radius: number;
  unit: "km" | "mi";
  km: number;
  days: number | null;
  conditions: string[];
  /** Whether a condition reads how zones moved over the window. */
  needsActivity: boolean;
  /** Whether it counts against the smaller allowance for searches that read much of the database. */
  wide: boolean;
}

export type Center = Pick<ZoneRow, "latitude" | "longitude">;

export interface Listing {
  orderBy: string;
  limit: number;
  all: boolean;
}

export const AREA_PARAMETERS = ["radius", "unit", "control", "has", "days", "held", "lost", "gained", "changed"];
export const LISTING_PARAMETERS = ["sort", "order", "limit", "all"];

export function parseCenter(params: URLSearchParams): Center {
  const latitude = decimal(params.get("lat"), "lat");
  const longitude = decimal(params.get("lon"), "lon");
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw badRequest("lat must be from -90 to 90 and lon from -180 to 180.");
  return { latitude, longitude };
}

function parseRadius(params: URLSearchParams): Pick<Area, "radius" | "unit" | "km"> {
  const unit = optionalOne(params, "unit", ["km", "mi"]) ?? "km";
  const radius = decimal(params.get("radius"), "radius");
  const km = unit === "mi" ? radius * KM_PER_MILE : radius;
  if (!(km > 0 && km <= MAX_RADIUS_KM)) {
    const max = unit === "mi" ? Math.floor(MAX_RADIUS_KM / KM_PER_MILE) : MAX_RADIUS_KM;
    throw badRequest(`radius must be above 0 and at most ${max} ${unit}.`);
  }
  return { radius, unit, km };
}

function movementConditions(params: URLSearchParams): string[] {
  return (Object.keys(MOVEMENTS) as (keyof typeof MOVEMENTS)[]).flatMap((name) =>
    listOf(params, name, ["any", "total", ...FACTIONS]).map((who) => {
      if (who === "any") return `(${FACTIONS.map(MOVEMENTS[name]).join(" OR ")})`;
      return who === "total" ? `${ACTIVITY_SORTS[name]} > 0` : MOVEMENTS[name](who);
    }),
  );
}

export function parseArea(params: URLSearchParams, defaultDays: number | null): Area {
  const overWindow = movementConditions(params);
  const held = optionalOne(params, "held", FACTIONS);
  // Has it now, or had it going into some update in the window.
  if (held) overWindow.push(`(control = ${CONTROL.indexOf(held)} OR ${held}_held > 0)`);

  const days = optionalNumber(params, "days", MAX_DAYS) ?? defaultDays;
  if (days === null && overWindow.length > 0) throw badRequest("Add days: held, lost, gained and changed look over a window.");
  const area = parseRadius(params);
  const windowedWide = days !== null && area.km > WINDOWED_WIDE_KM;
  if (windowedWide && days > WIDE_MAX_DAYS) throw badRequest(`Past ${WINDOWED_WIDE_KM} km, days can be at most ${WIDE_MAX_DAYS}.`);

  const conditions = [...overWindow];
  const control = optionalOne(params, "control", CONTROL);
  if (control) conditions.push(`control = ${CONTROL.indexOf(control)}`);
  const has = optionalOne(params, "has", Object.keys(PRESENT));
  if (has) conditions.push(`${PRESENT[has]} > 0`);
  return { ...area, days, conditions, needsActivity: overWindow.length > 0, wide: area.km > WIDE_KM || windowedWide };
}

export function parseListing(params: URLSearchParams): Listing {
  const sort = oneOf(params.get("sort") ?? "distance", "sort", Object.keys(SORTS));
  if (sort in ACTIVITY_SORTS && !params.has("days")) throw badRequest(`Add days: ${sort} is counted over a window.`);
  // A zone with no update in the window has no activity row, and the response shows it as zero.
  const by = sort in ACTIVITY_SORTS ? `coalesce(${SORTS[sort]}, 0)` : SORTS[sort];
  return {
    orderBy: `${by} ${sortOrder(params, sort === "distance" ? "asc" : "desc")} NULLS LAST, km, zone_id`,
    ...rowLimit(params, MAX_ALL),
  };
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;
const degrees = (angle: number): number => (angle * 180) / Math.PI;

/** Longitude ranges covering the circle: two when it crosses the antimeridian, everything when it reaches a pole. */
function longitudeRanges(center: Center, angle: number): [number, number][] {
  if (Math.abs(center.latitude) + degrees(angle) >= 90) return [[-180, 180]];
  const half = degrees(Math.asin(Math.sin(angle) / Math.cos(radians(center.latitude))));
  const west = center.longitude - half;
  const east = center.longitude + half;
  if (west < -180) return [[-180, east], [west + 360, 180]];
  if (east > 180) return [[west, 180], [-180, east - 360]];
  return [[west, east]];
}

function latitudeBands(center: Center, angle: number): number[] {
  const first = Math.floor(center.latitude - degrees(angle));
  const last = Math.floor(center.latitude + degrees(angle));
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

const DISTANCE_KM = `2 * ${EARTH_RADIUS_KM} * asin(min(1, sqrt(
  pow(sin(radians(z.latitude - ?5) / 2), 2) +
  cos(radians(?5)) * cos(radians(z.latitude)) * pow(sin(radians(z.longitude - ?6) / 2), 2))))`;

// CROSS JOIN fixes the join order, so each band and range is one seek into zones_by_place.
const matchedCte = ({ days, conditions }: Area, withActivity: boolean): string => `
  WITH near AS MATERIALIZED (
    SELECT * FROM (
      SELECT z.*, ${DISTANCE_KM} AS km
      FROM json_each(?3) band
      CROSS JOIN json_each(?4) lon
      CROSS JOIN zones z ON z.lat_band = band.value
        AND z.longitude BETWEEN lon.value ->> 0 AND lon.value ->> 1
    ) WHERE km <= ?7
  )
  ${days === null ? "" : `, changes AS MATERIALIZED (${changesSql("SELECT zone_id FROM near WHERE updated_at >= ?1")})`}
  ${withActivity ? `, activity AS (${activitySql("changes")})` : ""}
  , matched AS MATERIALIZED (
    SELECT * FROM near ${withActivity ? "LEFT JOIN activity USING (zone_id)" : ""}
    WHERE ${["TRUE", ...conditions].join(" AND ")}
  )`;

function areaBindings(center: Center, { km }: Area, window: Window | null) {
  const angle = (km * BBOX_MARGIN) / EARTH_RADIUS_KM;
  return [
    window ? endOf(window.from) : 0,
    window ? endOf(window.to) : 0,
    JSON.stringify(latitudeBands(center, angle)),
    JSON.stringify(longitudeRanges(center, angle)),
    center.latitude,
    center.longitude,
    km,
  ];
}

type FoundRow = ZoneRow & ActivityRow & Record<`total_${keyof Counts}`, number> & { km: number; matching: number };

export async function zonesNear(db: D1Database, center: Center, area: Area, listing: Listing, window: Window | null) {
  const { results } = await db
    .prepare(
      `${matchedCte(area, window !== null)}
      SELECT * FROM matched CROSS JOIN (SELECT count(*) AS matching, ${factionColumns((f) => `sum(${f}) AS total_${f}`)} FROM matched)
      ORDER BY ${listing.orderBy} LIMIT ?8`,
    )
    .bind(...areaBindings(center, area, window), listing.limit)
    .all<FoundRow>();
  const first = results.at(0);
  const matching = first?.matching ?? 0;
  if (listing.all && matching > MAX_ALL) {
    throw badRequest(`${matching} zones match and all=true returns at most ${MAX_ALL}. Use a smaller radius or add a filter.`, "too_many_zones");
  }
  return {
    matching_zones: matching,
    returned_zones: results.length,
    totals: perFaction((f) => first?.[`total_${f}`] ?? 0),
    zones: results.map((zone) => ({
      ...describeZone(zone),
      distance: Number((area.unit === "mi" ? zone.km / KM_PER_MILE : zone.km).toFixed(3)),
      ...describeState(zone),
      ...(window && { activity: describeActivity(zone) }),
    })),
  };
}

/** The matching zones' bots at the end of each day. Their totals now, less every change, is where the window opened,
 * so only zones that moved need reading. The first row carries those totals, as day -1. */
export async function areaHistory(db: D1Database, center: Center, area: Area, window: Window) {
  const { results } = await db
    .prepare(
      // D1 binds every number as a float, so without the cast the division keeps its fraction.
      `${matchedCte(area, area.needsActivity)}
      SELECT -1 AS day, count(*) AS updates, ${factionColumns((f) => `coalesce(sum(${f}), 0) AS ${f}`)} FROM matched
      UNION ALL
      SELECT (observed_at - CAST(?1 AS INTEGER)) / 86400, count(*), ${factionColumns((f) => `sum(${f}_change)`)}
      FROM changes WHERE zone_id IN (SELECT zone_id FROM matched) GROUP BY 1`,
    )
    .bind(...areaBindings(center, area, window))
    .all<Counts & { day: number; updates: number }>();
  const byDay = new Map(results.map((row) => [row.day, row]));
  const now = byDay.get(-1)!;
  byDay.delete(-1);

  let running = perFaction((f) => [...byDay.values()].reduce((sum, change) => sum - change[f], now[f]));
  return {
    matching_zones: now.updates,
    readings: daysIn(window).map((date, day) => {
      const change = byDay.get(day);
      running = perFaction((f) => running[f] + (change?.[f] ?? 0));
      return { date, ...running, updates: change?.updates ?? 0 };
    }),
  };
}
