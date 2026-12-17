import { ApiError, badRequest } from "./http.ts";
import { daysIn, endOf, isoTime, type Window } from "./snapshots.ts";

export const MAX_ZONE_IDS = 1_000;

export const FACTIONS = ["legion", "swarm", "faceless"] as const;
/** In the order of QONQR's codes. */
export const CONTROL = ["none", ...FACTIONS] as const;

interface StateRow {
  control: number | null;
  legion: number | null;
  swarm: number | null;
  faceless: number | null;
  captured_at: number | null;
  updated_at: number | null;
}

export interface ZoneRow extends StateRow {
  zone_id: number;
  description: string;
  country_id: number;
  region_id: number;
  latitude: number;
  longitude: number;
}

/** A known zone with no update yet reads as zero, and `recorded: false` says that is why. */
export const describeState = (row: StateRow) => ({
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

/** Every update from ?1 until ?2 as the change it made. `zoneIds` is a query yielding `zone_id`.
 * Reads from the last event before the window so its first change has something to be measured against. */
export const changesSql = (zoneIds: string): string => `
  SELECT * FROM (
    SELECT e.zone_id, e.observed_at,
      e.swarm - lag(e.swarm, 1, 0) OVER w AS swarm_change,
      e.faceless - lag(e.faceless, 1, 0) OVER w AS faceless_change,
      e.legion - lag(e.legion, 1, 0) OVER w AS legion_change,
      e.control, lag(e.control, 1, 0) OVER w AS previous_control
    FROM (${zoneIds}) wanted
    CROSS JOIN events e ON e.zone_id = wanted.zone_id AND e.observed_at < ?2 AND e.observed_at >= coalesce(
      (SELECT max(observed_at) FROM events WHERE zone_id = wanted.zone_id AND observed_at < ?1), ?1)
    WINDOW w AS (PARTITION BY e.zone_id ORDER BY e.observed_at)
  ) WHERE observed_at >= ?1`;

/** How each zone's bots moved in the window: the net, and the steps up and down that make it.
 * `<faction>_held` counts updates the faction held the zone going into. `changes` is a table of `changesSql` rows. */
export const activitySql = (changes: string): string => `
  SELECT zone_id, count(*) AS updates, count(DISTINCT observed_at / 86400) AS active_days,
    sum(control <> previous_control) AS control_changes,
    ${CONTROL.map((holder, code) => `sum(previous_control = ${code}) AS ${holder}_held`).join(", ")},
    sum(swarm_change) AS swarm_net, sum(max(swarm_change, 0)) AS swarm_added, sum(max(-swarm_change, 0)) AS swarm_removed,
    sum(faceless_change) AS faceless_net, sum(max(faceless_change, 0)) AS faceless_added, sum(max(-faceless_change, 0)) AS faceless_removed,
    sum(legion_change) AS legion_net, sum(max(legion_change, 0)) AS legion_added, sum(max(-legion_change, 0)) AS legion_removed
  FROM ${changes} GROUP BY zone_id`;

interface KnownStateRow extends StateRow {
  zone_id: number;
  known: number;
}

export type ActivityRow = Record<
  | "zone_id" | "updates" | "active_days" | "control_changes"
  | `${"swarm" | "faceless" | "legion"}_${"net" | "added" | "removed"}`,
  number
>;

export const describeActivity = (row: ActivityRow | undefined) => ({
  updates: row?.updates ?? 0,
  active_days: row?.active_days ?? 0,
  control_changes: row?.control_changes ?? 0,
  swarm: { net: row?.swarm_net ?? 0, added: row?.swarm_added ?? 0, removed: row?.swarm_removed ?? 0 },
  faceless: { net: row?.faceless_net ?? 0, added: row?.faceless_added ?? 0, removed: row?.faceless_removed ?? 0 },
  legion: { net: row?.legion_net ?? 0, added: row?.legion_added ?? 0, removed: row?.legion_removed ?? 0 },
});

export async function compareZones(db: D1Database, zoneIds: number[], window: Window) {
  const ids = JSON.stringify(zoneIds);
  const [from, to] = [endOf(window.from), endOf(window.to)];
  const [before, after, activity] = await db.batch([
    db.prepare(STATE_SQL).bind(ids, from),
    db.prepare(STATE_SQL).bind(ids, to),
    db.prepare(activitySql(`(${changesSql("SELECT value AS zone_id FROM json_each(?3)")})`)).bind(from, to, ids),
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

/** One row per day, quiet days included, each holding the state that day ended in. */
function dailyStates(start: StateRow, updates: StateRow[], window: Window) {
  let state = start;
  let next = 0;
  return daysIn(window).map((date) => {
    const first = next;
    while (next < updates.length && updates[next].updated_at! < endOf(date)) state = updates[next++];
    const { recorded, control, swarm, faceless, legion } = describeState(state);
    return { date, recorded, control, swarm, faceless, legion, updates: next - first };
  });
}

export async function zoneHistory(db: D1Database, zoneId: number, window: Window, daily: boolean) {
  const [from, to] = [endOf(window.from), endOf(window.to)];
  const [start, updates] = await db.batch<KnownStateRow>([
    db.prepare(STATE_SQL).bind(JSON.stringify([zoneId]), from),
    db
      .prepare("SELECT *, observed_at AS updated_at FROM events WHERE zone_id = ? AND observed_at >= ? AND observed_at < ? ORDER BY observed_at")
      .bind(zoneId, from, to),
  ]);
  return {
    start: describeState(start.results[0]),
    ...(daily
      ? { daily: dailyStates(start.results[0], updates.results, window) }
      : { updates: updates.results.map(describeState) }),
  };
}
