import { badRequest, flag, oneOf, positiveInteger } from "./http.ts";
import { addDays, parseDate } from "./snapshots.ts";

const DEFAULT_LIMIT = 100;
// More than the longest board holds.
const MAX_LIMIT = 10_000;

const MEASURES = {
  world: "bots deployed right now",
  bot_kills: "bots killed, lifetime",
  captures: "zones captured, lifetime",
  zone_leads: "zones led right now",
  harvest: "harvested, lifetime",
  recruit: "recruited, lifetime",
  ordnance: "ordnance used, lifetime",
};
const BOARDS = Object.keys(MEASURES) as (keyof typeof MEASURES)[];

const SORTS = { rank: "now.rank", value_change: "value_change", rank_change: "rank_change" };

export const LEADERBOARD_PARAMETERS = ["date", "days", "faction", "sort", "order", "limit", "all"];

/** A seek per board instead of a scan of every reading. */
const newestDay = (board: string): string => `(SELECT max(day) FROM leaderboards WHERE board = ${board})`;

export async function listBoards(db: D1Database) {
  const { results } = await db
    .prepare(
      `SELECT b.value AS board, ${newestDay("b.value")} AS latest,
        (SELECT min(day) FROM leaderboards WHERE board = b.value) AS earliest FROM json_each(?) b`,
    )
    .bind(JSON.stringify(BOARDS))
    .all<{ board: keyof typeof MEASURES; latest: string; earliest: string }>();
  return { boards: results.map((row) => ({ ...row, measures: MEASURES[row.board] })) };
}

/** Where a player stands on the newest reading of each board they are on. */
export async function currentStandings(db: D1Database, playerKey: string) {
  const { results } = await db
    .prepare(
      `SELECT l.board, l.day AS date, l.rank, l.value FROM json_each(?) b
      CROSS JOIN leaderboards l ON l.board = b.value AND l.day = ${newestDay("b.value")} AND l.player_key = ?`,
    )
    .bind(JSON.stringify(BOARDS), playerKey)
    .all();
  return results;
}

/** The newest reading on or before a date: a board is not read every single day. */
async function readingOn(db: D1Database, board: string, date: string): Promise<string> {
  const row = await db
    .prepare("SELECT max(day) AS day FROM leaderboards WHERE board = ? AND day <= ?")
    .bind(board, date)
    .first<{ day: string | null }>();
  if (!row?.day) throw badRequest("no_such_reading", `The ${board} board has no reading on or before ${date}.`);
  return row.day;
}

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
  const board = oneOf(rawBoard, "The board", BOARDS);
  const faction = params.has("faction") ? oneOf(params.get("faction")!, "faction", ["legion", "swarm", "faceless"]) : null;
  const sort = oneOf(params.get("sort") ?? "rank", "sort", Object.keys(SORTS) as (keyof typeof SORTS)[]);
  const order = oneOf(params.get("order") ?? (sort === "rank" ? "asc" : "desc"), "order", ["asc", "desc"]);
  const days = params.has("days") ? positiveInteger(params.get("days"), "days", 36_500) : null;
  if (days === null && sort !== "rank") throw badRequest("invalid_parameter", "Add days: a change needs an earlier reading to compare with.");
  const all = flag(params, "all");
  if (all && params.has("limit")) throw badRequest("invalid_parameter", "Send limit or all, not both.");
  const limit = all ? MAX_LIMIT : positiveInteger(params.get("limit") ?? DEFAULT_LIMIT, "limit", MAX_LIMIT);

  const date = await readingOn(db, board, params.has("date") ? parseDate(params.get("date"), "date") : "9999-12-31");
  const comparedWith = days === null ? null : await readingOn(db, board, addDays(date, -days));
  const { results } = await db
    .prepare(
      `SELECT now.rank, now.name, now.faction, now.value, was.rank AS previous_rank, was.value AS previous_value,
        now.value - was.value AS value_change, was.rank - now.rank AS rank_change, count(*) OVER () AS matching
      FROM leaderboards now
      LEFT JOIN leaderboards was ON was.board = now.board AND was.day = ?3 AND was.player_key = now.player_key
      WHERE now.board = ?1 AND now.day = ?2 AND (?4 IS NULL OR now.faction = ?4)
      ORDER BY ${SORTS[sort]} ${order} NULLS LAST, now.rank, now.player_key LIMIT ?5`,
    )
    .bind(board, date, comparedWith, faction, limit)
    .all<EntryRow>();
  return {
    board,
    measures: MEASURES[board],
    date,
    ...(comparedWith && { compared_with: comparedWith }),
    matching_players: results[0]?.matching ?? 0,
    returned_players: results.length,
    players: results.map(({ rank, name, faction, value, matching, ...change }) => ({
      rank,
      name,
      faction,
      value,
      ...(comparedWith && change),
    })),
  };
}
