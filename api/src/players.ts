import { FACTIONS } from "./factions.ts";
import { ApiError, badRequest, listOf, oneOf, optionalNumber, rowLimit, sortOrder } from "./http.ts";
import { currentStandings } from "./leaderboards.ts";
import { isoTime } from "./snapshots.ts";

// More than every player on record.
const MAX_LIMIT = 100_000;

const STATUSES = ["active", "on leave", "missing in action", "retired", "fallen"];

const BOUNDS = {
  min_level: "level >= ?",
  max_level: "level <= ?",
  min_medals: "medals_earned >= ?",
  max_medals: "medals_earned <= ?",
};

const SORTS = ["name", "level", "medals_earned", "rank_points", "start_date", "last_checked_at"] as const;

export const PLAYER_PARAMETERS = ["name", "faction", "status", ...Object.keys(BOUNDS), "has_medal", "missing_medal", "sort", "order", "limit", "all"];

interface PlayerRow {
  player_key: string;
  name: string;
  found: number;
  faction: string | null;
  level: number | null;
  status: string | null;
  current_rank: string | null;
  rank_points: number | null;
  current_rank_achieved_on: string | null;
  start_date: string | null;
  medals_earned: number | null;
  medals: string | null;
  profile_fetched_at: number | null;
  last_checked_at: number;
}

const describePlayer = ({ player_key, found, profile_fetched_at, last_checked_at, medals, ...profile }: PlayerRow) => ({
  ...profile,
  found: found === 1,
  profile_fetched_at: isoTime(profile_fetched_at),
  last_checked_at: isoTime(last_checked_at),
  medals: medals && (JSON.parse(medals) as Record<string, boolean>),
});

export async function playerProfile(db: D1Database, name: string) {
  const key = name.toLowerCase();
  const [players, standings] = await db.batch([db.prepare("SELECT * FROM players WHERE player_key = ?").bind(key), currentStandings(db, key)]);
  const player = players.results[0] as PlayerRow | undefined;
  if (!player) throw new ApiError(404, "unknown_player", `There is no player ${name} on record.`);
  return { ...describePlayer(player), leaderboards: standings.results };
}

/** Every stored profile names every medal, so any one of them is the list. */
async function medalNames(db: D1Database): Promise<string[]> {
  const row = await db.prepare("SELECT medals FROM players WHERE medals IS NOT NULL LIMIT 1").first<{ medals: string }>();
  return Object.keys(JSON.parse(row?.medals ?? "{}"));
}

export async function searchPlayers(db: D1Database, params: URLSearchParams, withMedals: boolean) {
  const conditions = ["TRUE"];
  const values: (string | number)[] = [];
  const where = (condition: string, value: string | number) => {
    conditions.push(condition);
    values.push(value);
  };

  const name = params.get("name");
  if (name?.trim() === "") throw badRequest("name must not be empty.");
  if (name) where("instr(player_key, ?) > 0", name.toLowerCase());
  for (const [column, allowed] of [["faction", FACTIONS], ["status", STATUSES]] as const) {
    const wanted = listOf(params, column, allowed);
    if (wanted.length) where(`${column} IN (SELECT value FROM json_each(?))`, JSON.stringify(wanted));
  }
  for (const [bound, condition] of Object.entries(BOUNDS)) {
    const value = optionalNumber(params, bound, 10_000, 0);
    if (value !== null) where(condition, value);
  }
  const known = params.has("has_medal") || params.has("missing_medal") ? await medalNames(db) : [];
  for (const [filter, earned] of [["has_medal", 1], ["missing_medal", 0]] as const) {
    for (const medal of listOf(params, filter, known)) where(`json_extract(medals, '$."' || ? || '"') = ${earned}`, medal);
  }
  const sort = oneOf(params.get("sort") ?? "name", "sort", SORTS);
  const order = sortOrder(params, sort === "name" ? "asc" : "desc");
  const { limit } = rowLimit(params, MAX_LIMIT);

  // About a kilobyte a row, so they stay out of the sort unless someone will see them.
  const medals = withMedals ? "medals" : "NULL AS medals";
  const { results } = await db
    .prepare(
      `SELECT player_key, name, faction, level, status, current_rank, rank_points, current_rank_achieved_on,
        start_date, medals_earned, found, profile_fetched_at, last_checked_at, ${medals}, count(*) OVER () AS matching
      FROM players WHERE ${conditions.join(" AND ")}
      ORDER BY ${sort === "name" ? "player_key" : sort} ${order} NULLS LAST, player_key LIMIT ?`,
    )
    .bind(...values, limit)
    .all<PlayerRow & { matching: number }>();
  return {
    matching_players: results.at(0)?.matching ?? 0,
    returned_players: results.length,
    players: results.map(({ matching, ...player }) => describePlayer(player)),
  };
}
