import { badRequest, oneOf, positiveInteger, rowLimit } from "./http.ts";
import { isoTime } from "./snapshots.ts";
import { FACTIONS } from "./zones.ts";

const POSITIONS = ["Prime", ...["Legion", "Swarm", "Faceless"].flatMap((side) => [1, 2, 3, 4, 5, 6].map((n) => `${side} ${n}`))];

// A week of readings, longer than any tournament.
const MAX_READINGS = 5_000;
const MAX_MINUTES = 10_080;

export const ATLANTIS_PARAMETERS = ["month", "minutes"];
export const HISTORY_PARAMETERS = ["month", "zone", "every", "limit", "all"];

type Counts = Record<(typeof FACTIONS)[number], number>;

interface TournamentRow {
  month: string;
  ends_at: number;
  stacking_days: number;
  battle_days: number;
  winner: string | null;
}

/** Whoever has the most bots there. A tie goes legion, swarm, faceless, as on the site. */
function holderOf(counts: Counts): string {
  const most = Math.max(...FACTIONS.map((faction) => counts[faction]));
  return most === 0 ? "none" : FACTIONS.find((faction) => counts[faction] === most)!;
}

const countsOf = ({ swarm, faceless, legion }: Counts): Counts => ({ swarm, faceless, legion });

const add = (a: Counts, b: Counts): Counts => ({
  swarm: a.swarm + b.swarm,
  faceless: a.faceless + b.faceless,
  legion: a.legion + b.legion,
});

const changeSince = (now: Counts, was: Counts | undefined): Counts | null =>
  was ? { swarm: now.swarm - was.swarm, faceless: now.faceless - was.faceless, legion: now.legion - was.legion } : null;

const NOTHING: Counts = { swarm: 0, faceless: 0, legion: 0 };

function zonesHeld(zones: Counts[]) {
  const held = { ...NOTHING, none: 0 };
  for (const zone of zones) held[holderOf(zone) as keyof typeof held] += 1;
  return held;
}

const describeTournament = ({ month, ends_at, stacking_days, battle_days, winner }: TournamentRow) => ({
  month,
  running: Date.now() / 1000 < ends_at,
  starts_at: `${month}-01T00:00:00Z`,
  ends_at: isoTime(ends_at),
  stacking_days,
  battle_days,
  winner,
});

async function findTournament(db: D1Database, month: string | null): Promise<TournamentRow> {
  const row = await db
    .prepare("SELECT * FROM atlantis_tournaments WHERE ?1 IS NULL OR month = ?1 ORDER BY month DESC LIMIT 1")
    .bind(month)
    .first<TournamentRow>();
  if (!row) throw badRequest("no_such_tournament", `There is no tournament on record for ${month}. /v1/atlantis/tournaments lists them.`);
  return row;
}

export async function listTournaments(db: D1Database) {
  const { results } = await db.prepare("SELECT * FROM atlantis_tournaments ORDER BY month DESC").all<TournamentRow>();
  return { tournaments: results.map(describeTournament) };
}

interface ZoneRow extends Counts {
  zone: string;
  name: string | null;
  cubes_allowed: number | null;
}

/** The newest reading of a tournament, against the earlier one nearest to `minutes` before it, or just the one before. */
export async function atlantisStandings(db: D1Database, params: URLSearchParams) {
  const minutes = params.has("minutes") ? positiveInteger(params.get("minutes"), "minutes", MAX_MINUTES) : 0;
  const tournament = await findTournament(db, params.get("month"));
  const { month } = tournament;
  const times = await db
    .prepare(
      `WITH r AS (SELECT DISTINCT observed_at AS at FROM atlantis_readings WHERE month = ?1), newest AS (SELECT max(at) AS at FROM r)
      SELECT at AS now,
        (SELECT r.at FROM r WHERE r.at < newest.at ORDER BY abs(newest.at - ?2 * 60 - r.at) LIMIT 1) AS was
      FROM newest`,
    )
    .bind(month, minutes)
    .first<{ now: number | null; was: number | null }>();
  const readingAt = db.prepare(
    "SELECT r.*, z.name, z.cubes_allowed FROM atlantis_readings r LEFT JOIN atlantis_zones z USING (month, zone) WHERE month = ? AND observed_at = ?",
  );
  const [now, was] = await db.batch<ZoneRow>([readingAt.bind(month, times?.now ?? 0), readingAt.bind(month, times?.was ?? 0)]);
  const earlier = new Map(was.results.map((row) => [row.zone, row]));
  const zones = now.results.sort((a, b) => POSITIONS.indexOf(a.zone) - POSITIONS.indexOf(b.zone));
  return {
    ...describeTournament(tournament),
    observed_at: isoTime(times?.now ?? null),
    compared_with: isoTime(times?.was ?? null),
    zones_held: zonesHeld(zones),
    totals: zones.reduce(add, NOTHING),
    zones: zones.map((row) => ({
      zone: row.zone,
      name: row.name,
      cubes_allowed: row.cubes_allowed === 1,
      holder: holderOf(row),
      ...countsOf(row),
      change: changeSince(row, earlier.get(row.zone)),
    })),
  };
}

/** Every reading of a tournament, for one zone or for all nineteen together, oldest first. */
export async function atlantisHistory(db: D1Database, params: URLSearchParams) {
  const zone = params.has("zone") ? oneOf(params.get("zone")!, "zone", POSITIONS) : null;
  const every = params.has("every") ? positiveInteger(params.get("every"), "every", MAX_MINUTES) : null;
  const { limit } = rowLimit(params, MAX_READINGS);
  const { month } = await findTournament(db, params.get("month"));
  const { results } = await db
    .prepare("SELECT observed_at, zone, legion, swarm, faceless FROM atlantis_readings WHERE month = ?1 AND (?2 IS NULL OR zone = ?2) ORDER BY observed_at")
    .bind(month, zone)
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
    ...zones.reduce(add, NOTHING),
  }));
  return {
    month,
    zone,
    matching_readings: readings.length,
    returned_readings: Math.min(limit, readings.length),
    readings: readings.map((reading, i) => ({ ...reading, change: changeSince(reading, readings[i - 1]) })).slice(-limit),
  };
}
