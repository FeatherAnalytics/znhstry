import { ApiError } from "./http.ts";
import { currentStandings } from "./leaderboards.ts";
import { isoTime } from "./snapshots.ts";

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
  medals: string | null;
  last_checked_at: number;
}

export async function playerProfile(db: D1Database, name: string) {
  const player = await db.prepare("SELECT * FROM players WHERE player_key = ?").bind(name.toLowerCase()).first<PlayerRow>();
  if (!player) throw new ApiError(404, "unknown_player", `There is no player ${name} on record.`);
  const { player_key, found, medals, last_checked_at, ...profile } = player;
  return {
    ...profile,
    found: found === 1,
    last_checked_at: isoTime(last_checked_at),
    medals: medals && (JSON.parse(medals) as Record<string, boolean>),
    leaderboards: await currentStandings(db, player_key),
  };
}
