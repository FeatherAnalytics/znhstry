import { FACTIONS, perFaction, type Counts } from "./factions.ts";
import { badRequest, notReady, optionalNumber, optionalOne, rowLimit } from "./http.ts";
import { isoTime } from "./snapshots.ts";

const POSITIONS = ["Prime", ...["Legion", "Swarm", "Faceless"].flatMap((side) => [1, 2, 3, 4, 5, 6].map((n) => `${side} ${n}`))];

// Longer than any tournament: a week of readings.
const MAX_READINGS = 5_000;
const MAX_MINUTES = 10_080;

interface TournamentRow {
  month: string;
  ends_at: number;
  stacking_days: number;
  battle_days: number;
  winner: string | null;
}

/** Whoever has the most bots there. A tie goes legion, swarm, faceless, as on the site. */
function holderOf(counts: Counts) {
  const most = Math.max(...FACTIONS.map((faction) => counts[faction]));
  return most === 0 ? "none" : FACTIONS.find((faction) => counts[faction] === most)!;
}

const sumOf = (zones: Counts[]): Counts => perFaction((f) => zones.reduce((sum, zone) => sum + zone[f], 0));

const changeSince = (now: Counts, was: Counts | undefined): Counts | null => (was ? perFaction((f) => now[f] - was[f]) : null);

function zonesHeld(zones: Counts[]) {
  const holders = zones.map(holderOf);
  const held = (by: string) => holders.filter((holder) => holder === by).length;
  return { ...perFaction(held), none: held("none") };
}

const describeTournament = ({ month, ends_at, ...rules }: TournamentRow) => ({
  month,
  running: Date.now() / 1000 < ends_at,
  starts_at: `${month}-01T00:00:00Z`,
  ends_at: isoTime(ends_at),
  ...rules,
});

async function findTournament(db: D1Database, params: URLSearchParams): Promise<TournamentRow> {
  const month = params.get("month");
  const row = await db
    .prepare("SELECT * FROM atlantis_tournaments WHERE ?1 IS NULL OR month = ?1 ORDER BY month DESC LIMIT 1")
    .bind(month)
    .first<TournamentRow>();
  if (!row && month === null) throw notReady();
  if (!row) throw badRequest(`There is no tournament on record for "${month}". Send a month as YYYY-MM; /v1/atlantis/tournaments lists them.`, "no_such_tournament");
  return row;
}

export async function listTournaments(db: D1Database) {
  const { results } = await db.prepare("SELECT * FROM atlantis_tournaments ORDER BY month DESC").all<TournamentRow>();
  return { tournaments: results.map(describeTournament) };
}

// Every reading covers all nineteen zones, so one zone's rows are the list of readings, and each lookup is a seek.
const READINGS = "atlantis_readings WHERE month = ?1 AND zone = 'Prime'";
const COMPARED_READINGS = `
  WITH newest AS (SELECT max(observed_at) AS at FROM ${READINGS}),
  target AS (SELECT at, at - ?2 * 60 AS wanted FROM newest)
  SELECT at AS now, (
    SELECT was FROM (
      SELECT max(observed_at) AS was FROM ${READINGS} AND observed_at < target.at AND observed_at <= target.wanted
      UNION ALL
      SELECT min(observed_at) FROM ${READINGS} AND observed_at < target.at AND observed_at > target.wanted
    ) WHERE was IS NOT NULL ORDER BY abs(was - target.wanted), was LIMIT 1
  ) AS was FROM target`;

interface ZoneRow extends Counts {
  zone: string;
  name: string;
  cubes_allowed: number;
}

/** The newest reading of a tournament, against the earlier one nearest to `minutes` before it, or just the one before. */
export async function atlantisStandings(db: D1Database, params: URLSearchParams) {
  const minutes = optionalNumber(params, "minutes", MAX_MINUTES) ?? 0;
  const tournament = await findTournament(db, params);
  const { month } = tournament;
  const times = (await db.prepare(COMPARED_READINGS).bind(month, minutes).first<{ now: number | null; was: number | null }>())!;
  // A new month's tournament row lands a moment before its first reading.
  if (times.now === null) throw notReady();
  const readingAt = db.prepare(
    "SELECT z.zone, z.name, z.cubes_allowed, r.legion, r.swarm, r.faceless FROM atlantis_zones z CROSS JOIN atlantis_readings r USING (month, zone) WHERE z.month = ? AND r.observed_at = ?",
  );
  const [now, was] = await db.batch<ZoneRow>([readingAt.bind(month, times.now), readingAt.bind(month, times.was)]);
  const earlier = new Map(was.results.map((row) => [row.zone, row]));
  const zones = now.results.sort((a, b) => POSITIONS.indexOf(a.zone) - POSITIONS.indexOf(b.zone));
  return {
    ...describeTournament(tournament),
    observed_at: isoTime(times.now),
    compared_with: isoTime(times.was),
    zones_held: zonesHeld(zones),
    totals: sumOf(zones),
    zones: zones.map((row) => ({
      zone: row.zone,
      name: row.name,
      cubes_allowed: row.cubes_allowed === 1,
      holder: holderOf(row),
      ...perFaction((f) => row[f]),
      change: changeSince(row, earlier.get(row.zone)),
    })),
  };
}

/** Every reading of a tournament, for one zone or for all nineteen together, oldest first. */
export async function atlantisHistory(db: D1Database, params: URLSearchParams) {
  const zone = optionalOne(params, "zone", POSITIONS);
  const every = optionalNumber(params, "every", MAX_MINUTES);
  const { limit } = rowLimit(params, MAX_READINGS);
  const { month } = await findTournament(db, params);
  const { results } = await db
    .prepare(`SELECT observed_at, legion, swarm, faceless FROM atlantis_readings WHERE month = ?1 ${zone ? "AND zone = ?2" : ""} ORDER BY observed_at`)
    .bind(month, ...(zone ? [zone] : []))
    .all<Counts & { observed_at: number }>();

  // Keyed by stretch of `every` minutes, so a later reading replaces an earlier one in the same stretch.
  const kept = new Map<number, { observed_at: number; zones: Counts[] }>();
  for (const row of results) {
    const key = every === null ? row.observed_at : Math.floor(row.observed_at / (every * 60));
    const reading = kept.get(key);
    if (reading?.observed_at === row.observed_at) reading.zones.push(row);
    else kept.set(key, { observed_at: row.observed_at, zones: [row] });
  }
  const readings = [...kept.values()].map(({ observed_at, zones }) => ({
    observed_at: isoTime(observed_at),
    ...(zone ? { holder: holderOf(zones[0]) } : { zones_held: zonesHeld(zones) }),
    ...sumOf(zones),
  }));
  return {
    month,
    zone,
    matching_readings: readings.length,
    returned_readings: Math.min(limit, readings.length),
    readings: readings.map((reading, i) => ({ ...reading, change: changeSince(reading, readings[i - 1]) })).slice(-limit),
  };
}
