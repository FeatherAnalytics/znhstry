import { badRequest, notReady, optionalNumber } from "./http.ts";

/** QONQR's release. Earlier rows are test data and backfill. */
export const RECORD_START = "2012-07-30";
/** A window opens at the end of `from`, so reaching the first day takes the day before it. */
const EARLIEST_FROM = "2012-07-29";
export const MAX_DAYS = 36_500;
const DAY_SECONDS = 86_400;

export interface SnapshotRow {
  day: string;
  zone_updates: number;
  last_update_at: number;
  loaded_at: number;
}

export const isoTime = (seconds: number | null): string | null =>
  seconds === null ? null : new Date(seconds * 1000).toISOString().replace(".000Z", "Z");

const startOf = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 1000;

/** The first second after the day: a snapshot is every event before this. */
export const endOf = (day: string): number => startOf(day) + DAY_SECONDS;

const addDays = (day: string, days: number): string => new Date((startOf(day) + days * DAY_SECONDS) * 1000).toISOString().slice(0, 10);

export const describeSnapshot = (row: SnapshotRow) => ({
  id: row.day,
  as_of: isoTime(endOf(row.day)),
  last_update_at: isoTime(row.last_update_at),
  loaded_at: isoTime(row.loaded_at),
  zone_updates: row.zone_updates,
});

export interface Newest {
  latest: SnapshotRow;
  previous: SnapshotRow;
}

export async function newestSnapshots(db: D1Database): Promise<Newest> {
  const { results } = await db.prepare("SELECT * FROM snapshots ORDER BY day DESC LIMIT 2").all<SnapshotRow>();
  const [latest, previous] = results;
  if (!latest || !previous) throw notReady();
  return { latest, previous };
}

export interface Window {
  from: string;
  to: string;
}

/** Every day a window covers: the day after `from` through `to`. */
export function daysIn({ from, to }: Window): string[] {
  const count = (startOf(to) - startOf(from)) / DAY_SECONDS;
  return Array.from({ length: count }, (_, i) => addDays(from, i + 1));
}

export function optionalDate(params: URLSearchParams, name: string): string | null {
  const raw = params.get(name);
  if (raw === null) return null;
  // A day such as 2026-02-30 parses, as March 2.
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(startOf(raw)) && addDays(raw, 0) === raw;
  if (!valid) throw badRequest(`${name} must be a date as YYYY-MM-DD.`);
  return raw;
}

/** `to` defaults to the newest snapshot; `from` is given outright or as `days` before `to`. */
export function resolveWindow(params: URLSearchParams, latest: string, defaultDays: number): Window {
  const to = optionalDate(params, "to") ?? latest;
  const days = optionalNumber(params, "days", MAX_DAYS);
  const given = optionalDate(params, "from");
  if (given !== null && days !== null) throw badRequest("Send from or days, not both.");
  const from = given ?? addDays(to, -(days ?? defaultDays));
  if (from < EARLIEST_FROM || to > latest) {
    throw badRequest(
      `That window opens at the end of ${from} and closes at the end of ${to}. The record runs from ${RECORD_START} to ${latest}, the newest complete day, so from can be ${EARLIEST_FROM} at the earliest.`,
      "no_such_snapshot",
    );
  }
  if (from >= to) throw badRequest("from must be before to.");
  return { from, to };
}
