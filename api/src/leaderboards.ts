import { FACTIONS } from "./factions.ts";
import { ApiError, badRequest, oneOf, optionalNumber, optionalOne, rowLimit, sortOrder } from "./http.ts";
import { MAX_DAYS, optionalDate } from "./snapshots.ts";

// More than the longest board holds.
const MAX_LIMIT = 10_000;

const MEASURES: Record<string, string> = {
  world: "bots deployed right now",
  bot_kills: "bots killed, lifetime",
  captures: "zones captured, lifetime",
  zone_leads: "zones led right now",
  harvest: "Qredits harvested, lifetime",
  recruit: "recruited players who reached level 100, lifetime",
  ordnance: "ordnance, lifetime",
};
const BOARDS = JSON.stringify(Object.keys(MEASURES));

/** A seek per board instead of a scan of every reading. */
const NEWEST_DAY = "(SELECT max(day) FROM leaderboards WHERE board = b.value)";

export async function listBoards(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT b.value AS board, ${NEWEST_DAY} AS latest,
        (SELECT min(day) FROM leaderboards WHERE board = b.value) AS earliest FROM json_each(?) b`,
    )
    .bind(BOARDS)
    .all<{ board: string; latest: string; earliest: string }>();
  return { boards: results.map((row) => ({ ...row, measures: MEASURES[row.board] })) };
}

/** Where a player stands on the newest reading of each board they are on. */
export const currentStandings = (db: D1Database, playerKey: string) =>
  db
    .prepare(
      `SELECT l.board, l.day AS date, l.rank, l.value FROM json_each(?) b
      CROSS JOIN leaderboards l ON l.board = b.value AND l.day = ${NEWEST_DAY} AND l.player_key = ?`,
    )
    .bind(BOARDS, playerKey);

/** The newest reading on or before a date, and the one `days` before that: a board is not read every single day. */
async function findReadings(db: D1Database, board: string, date: string | null, days: number | null) {
  const found = await db
    .prepare(
      `WITH now AS (SELECT max(day) AS day FROM leaderboards WHERE board = ?1 AND day <= coalesce(?2, '9999'))
      SELECT day, (SELECT max(day) FROM leaderboards WHERE board = ?1 AND day <= date(now.day, '-' || ?3 || ' days')) AS earlier FROM now`,
    )
    .bind(board, date, days)
    .first<{ day: string | null; earlier: string | null }>();
  if (!found?.day) throw badRequest(`The ${board} board has no reading on or before ${date}.`, "no_such_reading");
  if (days !== null && !found.earlier) throw badRequest(`The ${board} board has no reading ${days} days before ${found.day}.`, "no_such_reading");
  return { day: found.day, earlier: found.earlier };
}

const SORTS = { rank: "now.rank", value_change: "value_change", rank_change: "rank_change" };

interface EntryRow {
  rank: number;
  name: string;
  faction: string;
  value: number;
  previous_rank: number | null;
  previous_value: number | null;
  value_change: number | null;
  rank_change: number | null;
  matching: number;
}

export async function leaderboard(db: D1Database, rawBoard: string, params: URLSearchParams) {
  const board = rawBoard.toLowerCase();
  if (!Object.hasOwn(MEASURES, board)) {
    throw new ApiError(404, "unknown_board", `There is no ${rawBoard} board. Use: ${Object.keys(MEASURES).join(", ")}.`);
  }
  const faction = optionalOne(params, "faction", FACTIONS);
  const days = optionalNumber(params, "days", MAX_DAYS);
  const sort = oneOf(params.get("sort") ?? "rank", "sort", Object.keys(SORTS) as (keyof typeof SORTS)[]);
  if (days === null && sort !== "rank") throw badRequest(`Add days: ${sort} needs an earlier reading to compare with.`);
  const order = sortOrder(params, sort === "rank" ? "asc" : "desc");
  const { limit } = rowLimit(params, MAX_LIMIT);

  const { day, earlier } = await findReadings(db, board, optionalDate(params, "date"), days);
  const { results } = await db
    .prepare(
      `SELECT now.rank, now.name, now.faction, now.value, was.rank AS previous_rank, was.value AS previous_value,
        now.value - was.value AS value_change, was.rank - now.rank AS rank_change, count(*) OVER () AS matching
      FROM leaderboards now
      LEFT JOIN leaderboards was ON was.board = now.board AND was.day = ?3 AND was.player_key = now.player_key
      WHERE now.board = ?1 AND now.day = ?2 AND (?4 IS NULL OR now.faction = ?4)
      ORDER BY ${SORTS[sort]} ${order} NULLS LAST, now.rank, now.player_key LIMIT ?5`,
    )
    .bind(board, day, earlier, faction, limit)
    .all<EntryRow>();
  return {
    board,
    measures: MEASURES[board],
    date: day,
    compared_with: earlier,
    matching_players: results.at(0)?.matching ?? 0,
    returned_players: results.length,
    players: results.map(({ rank, name, faction, value, matching, ...change }) => ({ rank, name, faction, value, ...(earlier && change) })),
  };
}
