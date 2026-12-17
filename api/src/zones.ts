import { ApiError, badRequest } from "./http.ts";
import { endOf, isoTime, type Window } from "./snapshots.ts";

export const MAX_ZONE_IDS = 1_000;
export const MAX_RADIUS_KM = 100;
const KM_PER_MILE = 1.609344;
const EARTH_RADIUS_KM = 6_371;
// The box must never be tighter than the circle it precedes, or edge zones vanish.
const BBOX_MARGIN = 1.05;

const CONTROL = ["none", "legion", "swarm", "faceless"] as const;

interface StateRow {
  control: number | null;
  legion: number | null;
  swarm: number | null;
  faceless: number | null;
  captured_at: number | null;
  updated_at: number | null;
}

interface ZoneRow extends StateRow {
  zone_id: number;
  description: string;
  country_id: number;
  region_id: number;
  latitude: number;
  longitude: number;
}

/** A known zone with no update yet reads as zero, and `recorded: false` says nobody measured that zero. */
const describeState = (row: StateRow) => ({
  recorded: row.updated_at !== null,
  control: CONTROL[row.control ?? 0],
  swarm: row.swarm ?? 0,
  faceless: row.faceless ?? 0,
  legion: row.legion ?? 0,
  captured_at: isoTime(row.captured_at),
  last_update_at: isoTime(row.updated_at),
});

export async function findZone(db: D1Database, id: number): Promise<ZoneRow> {
  const zone = await db.prepare("SELECT * FROM zones WHERE zone_id = ?").bind(id).first<ZoneRow>();
  if (!zone) throw new ApiError(404, "unknown_zone", `There is no zone ${id}.`);
  return zone;
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

function distanceKm(a: ZoneRow, b: ZoneRow): number {
  const h =
    Math.sin(radians(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(radians(b.longitude - a.longitude) / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Longitude ranges covering the circle: two when it crosses the antimeridian, everything when it reaches a pole. */
function longitudeRanges(center: ZoneRow, angle: number): [number, number][] {
  if (Math.abs(center.latitude) + (angle * 180) / Math.PI >= 90) return [[-180, 180]];
  const half = (Math.asin(Math.sin(angle) / Math.cos(radians(center.latitude))) * 180) / Math.PI;
  const west = center.longitude - half;
  const east = center.longitude + half;
  if (west < -180) return [[-180, east], [west + 360, 180]];
  if (east > 180) return [[west, 180], [-180, east - 360]];
  return [[west, east]];
}

export type Unit = "km" | "mi";

export function parseRadius(rawRadius: string | null, rawUnit: string | null): { radius: number; unit: Unit; km: number } {
  const unit = rawUnit ?? "km";
  if (unit !== "km" && unit !== "mi") throw badRequest("invalid_parameter", "unit must be km or mi.");
  const radius = rawRadius ? Number(rawRadius) : NaN;
  const km = unit === "mi" ? radius * KM_PER_MILE : radius;
  if (!(km > 0 && km <= MAX_RADIUS_KM)) {
    const max = unit === "mi" ? Math.floor((MAX_RADIUS_KM / KM_PER_MILE) * 10) / 10 : MAX_RADIUS_KM;
    throw badRequest("invalid_parameter", `radius must be above 0 and at most ${max} ${unit}.`);
  }
  return { radius, unit, km };
}

export async function zonesNear(db: D1Database, center: ZoneRow, km: number, unit: Unit) {
  const angle = (km * BBOX_MARGIN) / EARTH_RADIUS_KM;
  const latitudeHalf = (angle * 180) / Math.PI;
  const firstBand = Math.floor(center.latitude - latitudeHalf);
  const lastBand = Math.floor(center.latitude + latitudeHalf);
  const bands = Array.from({ length: lastBand - firstBand + 1 }, (_, i) => firstBand + i);
  const statement = db.prepare(
    "SELECT * FROM zones WHERE lat_band IN (SELECT value FROM json_each(?)) AND longitude BETWEEN ? AND ?",
  );
  const boxes = await db.batch<ZoneRow>(
    longitudeRanges(center, angle).map(([west, east]) => statement.bind(JSON.stringify(bands), west, east)),
  );
  return boxes
    .flatMap((box) => box.results)
    .map((zone) => ({ zone, distance: distanceKm(center, zone) }))
    .filter(({ distance }) => distance <= km)
    .sort((a, b) => a.distance - b.distance || a.zone.zone_id - b.zone.zone_id)
    .map(({ zone, distance }) => ({
      zone_id: zone.zone_id,
      description: zone.description,
      country_id: zone.country_id,
      region_id: zone.region_id,
      latitude: zone.latitude,
      longitude: zone.longitude,
      distance: Number((unit === "mi" ? distance / KM_PER_MILE : distance).toFixed(3)),
      ...describeState(zone),
    }));
}

export function parseZoneIds(raw: unknown): number[] {
  const valid = Array.isArray(raw) && raw.length > 0 && raw.length <= MAX_ZONE_IDS && raw.every((id) => Number.isSafeInteger(id) && id > 0);
  if (!valid) throw badRequest("invalid_parameter", `zone_ids must be a list of 1 to ${MAX_ZONE_IDS} zone IDs.`);
  return [...new Set(raw as number[])];
}

// Each zone's last event before a moment. `known` separates a zone with no events from an ID that is not a zone.
const STATE_SQL = `
  SELECT ids.value AS zone_id, z.zone_id IS NOT NULL AS known, e.control, e.legion, e.swarm,
    e.faceless, e.captured_at, e.observed_at AS updated_at
  FROM json_each(?1) ids
  LEFT JOIN zones z ON z.zone_id = ids.value
  LEFT JOIN events e ON e.zone_id = ids.value AND e.observed_at =
    (SELECT max(observed_at) FROM events WHERE zone_id = ids.value AND observed_at < ?2)`;

// Reads from the last event before the window so its first change has something to be measured against.
const ACTIVITY_SQL = `
  WITH steps AS (
    SELECT e.*,
      swarm - lag(swarm, 1, 0) OVER w AS swarm_change,
      faceless - lag(faceless, 1, 0) OVER w AS faceless_change,
      legion - lag(legion, 1, 0) OVER w AS legion_change,
      control <> lag(control, 1, 0) OVER w AS changed_hands
    FROM json_each(?1) ids
    JOIN events e ON e.zone_id = ids.value AND e.observed_at < ?3 AND e.observed_at >= coalesce(
      (SELECT max(observed_at) FROM events WHERE zone_id = ids.value AND observed_at < ?2), ?2)
    WINDOW w AS (PARTITION BY e.zone_id ORDER BY e.observed_at)
  )
  SELECT zone_id, count(*) AS updates, count(DISTINCT observed_at / 86400) AS active_days,
    sum(changed_hands) AS control_changes,
    sum(max(swarm_change, 0)) AS swarm_gained, sum(max(-swarm_change, 0)) AS swarm_lost,
    sum(max(faceless_change, 0)) AS faceless_gained, sum(max(-faceless_change, 0)) AS faceless_lost,
    sum(max(legion_change, 0)) AS legion_gained, sum(max(-legion_change, 0)) AS legion_lost
  FROM steps WHERE observed_at >= ?2 GROUP BY zone_id`;

interface KnownStateRow extends StateRow {
  zone_id: number;
  known: number;
}

type ActivityRow = Record<
  | "zone_id" | "updates" | "active_days" | "control_changes"
  | "swarm_gained" | "swarm_lost" | "faceless_gained" | "faceless_lost" | "legion_gained" | "legion_lost",
  number
>;

const describeActivity = (row: ActivityRow | undefined) => ({
  updates: row?.updates ?? 0,
  active_days: row?.active_days ?? 0,
  control_changes: row?.control_changes ?? 0,
  swarm: { gained: row?.swarm_gained ?? 0, lost: row?.swarm_lost ?? 0 },
  faceless: { gained: row?.faceless_gained ?? 0, lost: row?.faceless_lost ?? 0 },
  legion: { gained: row?.legion_gained ?? 0, lost: row?.legion_lost ?? 0 },
});

export async function compareZones(db: D1Database, zoneIds: number[], window: Window) {
  const ids = JSON.stringify(zoneIds);
  const [from, to] = [endOf(window.from), endOf(window.to)];
  const [before, after, activity] = await db.batch([
    db.prepare(STATE_SQL).bind(ids, from),
    db.prepare(STATE_SQL).bind(ids, to),
    db.prepare(ACTIVITY_SQL).bind(ids, from, to),
  ]);
  const afterById = new Map((after.results as KnownStateRow[]).map((row) => [row.zone_id, row]));
  const activityById = new Map((activity.results as ActivityRow[]).map((row) => [row.zone_id, row]));
  const states = before.results as KnownStateRow[];
  return {
    zones: states
      .filter((row) => row.known)
      .map((row) => ({
        zone_id: row.zone_id,
        before: describeState(row),
        after: describeState(afterById.get(row.zone_id)!),
        activity: describeActivity(activityById.get(row.zone_id)),
      })),
    unknown_zone_ids: states.filter((row) => !row.known).map((row) => row.zone_id),
  };
}

export async function zoneHistory(db: D1Database, zoneId: number, window: Window) {
  const [from, to] = [endOf(window.from), endOf(window.to)];
  const [start, updates] = await db.batch<KnownStateRow>([
    db.prepare(STATE_SQL).bind(JSON.stringify([zoneId]), from),
    db
      .prepare("SELECT *, observed_at AS updated_at FROM events WHERE zone_id = ? AND observed_at >= ? AND observed_at < ? ORDER BY observed_at")
      .bind(zoneId, from, to),
  ]);
  return { start: describeState(start.results[0]!), updates: updates.results.map(describeState) };
}
