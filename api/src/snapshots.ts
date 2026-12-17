import { ApiError, badRequest, positiveInteger } from "./http.ts";

/** QONQR's release. Earlier rows are test data and backfill. */
export const RECORD_START = "2012-07-30";
const DAY_SECONDS = 86_400;

export interface SnapshotRow {
  day: string;
  partial: number;
  zone_updates: number;
  last_update_at: number;
  loaded_at: number;
}

export const isoTime = (seconds: number | null): string | null =>
  seconds === null ? null : new Date(seconds * 1000).toISOString().replace(".000Z", "Z");

const startOf = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 1000;

/** The first second after the day: a snapshot is every event before this. */
export const endOf = (day: string): number => startOf(day) + DAY_SECONDS;

const addDays = (day: string, days: number): string =>
  new Date((startOf(day) + days * DAY_SECONDS) * 1000).toISOString().slice(0, 10);

export const describeSnapshot = (row: SnapshotRow) => ({
  id: row.day,
  as_of: isoTime(endOf(row.day)),
  last_update_at: isoTime(row.last_update_at),
  loaded_at: isoTime(row.loaded_at),
  zone_updates: row.zone_updates,
  partial: row.partial === 1,
});

export async function newestSnapshots(db: D1Database): Promise<{ latest: SnapshotRow; previous: SnapshotRow }> {
  const { results } = await db.prepare("SELECT * FROM snapshots ORDER BY day DESC LIMIT 2").all<SnapshotRow>();
  const [latest, previous] = results;
  if (!latest || !previous) throw new ApiError(503, "not_ready", "No snapshot has been loaded yet.");
  return { latest, previous };
}

function parseDay(raw: unknown, name: string, latest: string): string {
  const valid = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(startOf(raw)) && addDays(raw, 0) === raw;
  if (!valid) throw badRequest("invalid_date", `${name} must be a date as YYYY-MM-DD.`);
  if (raw < RECORD_START || raw > latest) {
    throw badRequest("no_such_snapshot", `${name} must be from ${RECORD_START} to ${latest}, the newest complete day.`);
  }
  return raw;
}

export interface Window {
  from: string;
  to: string;
}

/** `to` defaults to the newest snapshot; `from` is given outright or as `days` before `to`. */
export function resolveWindow(input: { from?: unknown; to?: unknown; days?: unknown }, latest: string, defaultDays: number): Window {
  const to = input.to === undefined ? latest : parseDay(input.to, "to", latest);
  if (input.from !== undefined && input.days !== undefined) {
    throw badRequest("invalid_parameter", "Send from or days, not both.");
  }
  if (input.from === undefined) {
    const days = input.days === undefined ? defaultDays : positiveInteger(input.days, "days", 36_500);
    return { from: parseDay(addDays(to, -days), "The start of the window", latest), to };
  }
  const from = parseDay(input.from, "from", latest);
  if (from >= to) throw badRequest("invalid_parameter", "from must be before to.");
  return { from, to };
}

/** The window's days that upstream mostly lost, whose changes are missing or dated later. */
export async function partialDays(db: D1Database, { from, to }: Window): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT day FROM snapshots WHERE partial = 1 AND day BETWEEN ? AND ? ORDER BY day")
    .bind(from, to)
    .all<{ day: string }>();
  return results.map((row) => row.day);
}
