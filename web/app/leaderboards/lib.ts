import { loadJson } from "@/lib/format";

/** `leaderboards.json.br`, written by `_export_leaderboards`: each of the seven top-level boards at its newest reading of every week, positional to keep it small. */
export interface LeaderboardsPayload {
  dates: string[];
  factions: string[];
  /** [name, level, status, current_rank, start_date]; profile fields null when never fetched. */
  players: [string, number | null, string | null, string | null, string | null][];
  /** board -> [date_index, player_index, rank, value, faction_index] */
  entries: Record<string, [number, number, number, number, number][]>;
  /** [date, total_zones, uncaptured_pct] */
  world_totals: [string, number, number][];
}

export const BOARDS: { key: string; label: string; subtitle?: string }[] = [
  { key: "world", label: "World", subtitle: "Deployed bots" },
  { key: "bot_kills", label: "Bot Kills" },
  { key: "captures", label: "Zone Captures" },
  { key: "zone_leads", label: "Zone Leads" },
  { key: "harvest", label: "Harvest", subtitle: "Credits collected" },
  { key: "recruit", label: "Recruit" },
  { key: "ordnance", label: "Ordnance" },
];

export function fetchLeaderboards(base: string): Promise<LeaderboardsPayload> {
  return loadJson(`${base}/leaderboards.json.br`);
}

export interface Standing {
  name: string;
  faction: string | null;
  rank: number;
  value: number;
  /** Positive when the player moved up; null when they were not on the previous reading. */
  rankChange: number | null;
  valueChange: number | null;
  isNew: boolean;
}

/** The board's collection dates, as indexes into `dates`, oldest first. */
export function boardDates(data: LeaderboardsPayload, board: string): number[] {
  return [...new Set((data.entries[board] ?? []).map((e) => e[0]))].sort((a, b) => a - b);
}

/** One board's standings at one reading, with the changes since the board's previous reading in the file. */
export function standings(data: LeaderboardsPayload, board: string, dateIndex: number): Standing[] {
  const rows = data.entries[board] ?? [];
  const dates = boardDates(data, board);
  const prevDate = dates[dates.indexOf(dateIndex) - 1];
  const previous = new Map(rows.filter((e) => e[0] === prevDate).map((e) => [e[1], e]));
  const hasPrevious = prevDate !== undefined;
  return rows
    .filter((e) => e[0] === dateIndex)
    .map(([, player, rank, value, faction]) => {
      const before = previous.get(player);
      return {
        name: data.players[player][0],
        faction: data.factions[faction] ?? null,
        rank,
        value,
        rankChange: before ? before[2] - rank : null,
        valueChange: before ? value - before[3] : null,
        isNew: hasPrevious && !before,
      };
    });
}

export interface BoardHistory {
  board: string;
  /** One point per collection of this board, oldest first; null where the player was not listed. */
  values: (number | null)[];
  latest: Standing | null;
  /** The board's newest reading, and the one its changes are measured from. */
  asOf: string;
  since: string | null;
}

/** Everything the boards say about one player, by board. */
export function playerHistory(data: LeaderboardsPayload, playerKey: string): BoardHistory[] {
  const player = data.players.findIndex((p) => p[0].toLowerCase() === playerKey);
  if (player < 0) return [];
  return BOARDS.flatMap(({ key }) => {
    const dates = boardDates(data, key);
    const mine = new Map((data.entries[key] ?? []).filter((e) => e[1] === player).map((e) => [e[0], e]));
    if (mine.size === 0) return [];
    const last = dates[dates.length - 1];
    return [{
      board: key,
      values: dates.map((d) => mine.get(d)?.[3] ?? null),
      latest: mine.has(last) ? standings(data, key, last).find((s) => s.name === data.players[player][0]) ?? null : null,
      asOf: data.dates[last],
      since: dates.length > 1 ? data.dates[dates[dates.length - 2]] : null,
    }];
  });
}

const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function formatDay(iso: string): string {
  return dayFmt.format(new Date(iso + "T00:00:00Z"));
}

export function signed(n: number): string {
  return (n > 0 ? "+" : "") + n.toLocaleString("en-US");
}
