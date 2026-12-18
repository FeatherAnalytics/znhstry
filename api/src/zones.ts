import { CONTROL, factionColumns, perFaction, type Faction } from "./factions.ts";
import { ApiError, badRequest, wholeNumber } from "./http.ts";
import { daysIn, endOf, isoTime, type Window } from "./snapshots.ts";

const MAX_ZONE_IDS = 1_000;

type StateRow = Record<"control" | "captured_at" | "updated_at" | Faction, number | null>;

export interface ZoneRow extends StateRow {
  zone_id: number;
  description: string;
  country_id: number;
  country: string | null;
  region_id: number;
  region: string | null;
  latitude: number;
  longitude: number;
}

/** A known zone with no update yet reads as zero, and `recorded: false` says that is why. */
export const describeState = (row: StateRow) => ({
  recorded: row.updated_at !== null,
  control: CONTROL[row.control ?? 0],
  ...perFaction((faction) => row[faction] ?? 0),
  captured_at: isoTime(row.captured_at),
  last_update_at: isoTime(row.updated_at),
});

export const describeZone = ({ zone_id, description, country_id, country, region_id, region, latitude, longitude }: ZoneRow) =>
  ({ zone_id, description, country_id, country, region_id, region, latitude, longitude });

const parseZoneId = (raw: string): number => wholeNumber(raw, "A zone ID", Number.MAX_SAFE_INTEGER);

export async function findZone(db: D1Database, rawId: string): Promise<ZoneRow> {
  const id = parseZoneId(rawId);
  const zone = await db.prepare("SELECT * FROM zones WHERE zone_id = ?").bind(id).first<ZoneRow>();
  if (!zone) throw new ApiError(404, "unknown_zone", `There is no zone ${id}.`);
  return zone;
}

export function parseZoneIds(raw: string | null): number[] {
  // As numbers before removing repeats: 7 and 07 are one zone, and a zone listed twice has its activity counted twice.
  const ids = raw ? [...new Set(raw.split(",").map((id) => parseZoneId(id.trim())))] : [];
  if (ids.length === 0 || ids.length > MAX_ZONE_IDS) throw badRequest(`zone_ids must be 1 to ${MAX_ZONE_IDS} zone IDs, separated by commas.`);
  return ids;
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
    SELECT e.zone_id, e.observed_at, e.control, lag(e.control, 1, 0) OVER w AS previous_control,
      ${factionColumns((f) => `e.${f} - lag(e.${f}, 1, 0) OVER w AS ${f}_change`)}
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
    ${factionColumns((f) => `sum(previous_control = ${CONTROL.indexOf(f)}) AS ${f}_held`)},
    ${factionColumns((f) => `sum(${f}_change) AS ${f}_net, sum(max(${f}_change, 0)) AS ${f}_added, sum(max(-${f}_change, 0)) AS ${f}_removed`)}
  FROM ${changes} GROUP BY zone_id`;

export type ActivityRow = Record<"zone_id" | "updates" | "active_days" | "control_changes" | `${Faction}_${"net" | "added" | "removed"}`, number>;

export const describeActivity = (row: ActivityRow | undefined) => ({
  updates: row?.updates ?? 0,
  active_days: row?.active_days ?? 0,
  control_changes: row?.control_changes ?? 0,
  ...perFaction((f) => ({ net: row?.[`${f}_net`] ?? 0, added: row?.[`${f}_added`] ?? 0, removed: row?.[`${f}_removed`] ?? 0 })),
});

interface KnownStateRow extends StateRow {
  zone_id: number;
  known: number;
}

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
    window,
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
    const { captured_at, last_update_at, ...standing } = describeState(state);
    return { date, ...standing, updates: next - first };
  });
}

export async function zoneHistory(db: D1Database, zone: ZoneRow, window: Window, daily: boolean) {
  const [from, to] = [endOf(window.from), endOf(window.to)];
  const [{ results: [start] }, { results: updates }] = await db.batch<KnownStateRow>([
    db.prepare(STATE_SQL).bind(JSON.stringify([zone.zone_id]), from),
    db
      .prepare("SELECT *, observed_at AS updated_at FROM events WHERE zone_id = ? AND observed_at >= ? AND observed_at < ? ORDER BY observed_at")
      .bind(zone.zone_id, from, to),
  ]);
  return {
    zone_id: zone.zone_id,
    description: zone.description,
    window,
    start: describeState(start),
    readings: daily ? dailyStates(start, updates, window) : updates.map(describeState),
  };
}
