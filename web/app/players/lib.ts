/** `players/index.json.br` and `players/<shard>.json.br`, written by `_export_players`. */

import { factionColor, type PlayerMonthRow } from "../atlantis/lib";

export interface IndexEntry {
  name: string;
  key: string;
  faction: string | null;
  shard: number;
}

/** [month, reports, launches, kills, lost] — regular (non-Atlantis) battle reports. */
type BattleMonth = [string, number, number, number, number];
/** [latitude, longitude, reports, zone, zone_id, first_date, last_date] — every zone a regular battle report put them in. */
export type MazZone = [number, number, number, string, number, string, string];

export interface PlayerDetail {
  name: string;
  /** [level, faction, status, current_rank, rank_points, current_rank_achieved_on, start_date, last_checked]; all null when never found. */
  profile: [number | null, string | null, string | null, string | null, number | null, string | null, string | null, string | null];
  /** One character per medal: 1 earned, 0 not, - not yet collected. Null when never found. */
  medals: string | null;
  battles?: BattleMonth[];
  maz?: MazZone[];
  /** The same rows the Atlantis All Time player detail reads. */
  atlantis?: PlayerMonthRow[];
  /** [top_three, first, second, third] */
  podium?: [number, number, number, number];
}

interface Shard {
  medals: string[];
  players: Record<string, PlayerDetail>;
}

export async function fetchIndex(base: string): Promise<IndexEntry[]> {
  const res = await fetch(`${base}/players/index.json.br`);
  if (!res.ok) throw new Error(`players: ${res.status}`);
  const { factions, shards } = (await res.json()) as { factions: string[]; shards: [string, number][][] };
  return shards
    .flatMap((rows, shard) => rows.map(([name, f]) => ({ name, key: name.toLowerCase(), faction: factions[f] ?? null, shard })))
    .sort((a, b) => a.key.localeCompare(b.key));
}

const shards = new Map<string, Promise<Shard>>();

function fetchShard(base: string, shard: number): Promise<Shard> {
  const url = `${base}/players/${shard}.json.br`;
  let pending = shards.get(url);
  if (!pending) {
    pending = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`players/${shard}: ${res.status}`);
      return res.json() as Promise<Shard>;
    });
    // One transient failure must not make the shard unloadable for the life of the page.
    pending.catch(() => shards.delete(url));
    shards.set(url, pending);
  }
  return pending;
}

export interface Player extends PlayerDetail {
  medalNames: string[];
}

export async function fetchPlayer(base: string, entry: IndexEntry): Promise<Player | null> {
  const shard = await fetchShard(base, entry.shard);
  const detail = shard.players[entry.key];
  return detail ? { ...detail, medalNames: shard.medals } : null;
}

/** Names starting with the query first, then names containing it. */
export function suggest(index: IndexEntry[], query: string, limit = 10): IndexEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const starts: IndexEntry[] = [];
  const contains: IndexEntry[] = [];
  for (const entry of index) {
    if (entry.key.startsWith(q)) starts.push(entry);
    else if (contains.length < limit && entry.key.includes(q)) contains.push(entry);
    if (starts.length >= limit) break;
  }
  return [...starts, ...contains].slice(0, limit);
}

export const MERCENARY_MEDALS = ["Spy", "Double Agent", "Rogue Agent"];

export function earned(player: Player, medal: string): boolean | null {
  const c = player.medals?.[player.medalNames.indexOf(medal)];
  return c === "1" ? true : c === "0" ? false : null;
}

export function isMercenary(player: Player): boolean {
  return MERCENARY_MEDALS.every((m) => earned(player, m) === true);
}

/** A Mercenary has fought for every faction, so no one faction's color is theirs. */
export function nameColor(player: Player): string {
  if (isMercenary(player)) return "var(--gold)";
  return player.profile[1] ? factionColor(player.profile[1]) : "var(--text)";
}

export interface BattleTotals {
  reports: number;
  launches: number;
  kills: number;
  lost: number;
  first: string;
  last: string;
}

export function battleTotals(player: Player): BattleTotals | null {
  const rows = player.battles;
  if (!rows?.length) return null;
  return {
    reports: rows.reduce((s, r) => s + r[1], 0),
    launches: rows.reduce((s, r) => s + r[2], 0),
    kills: rows.reduce((s, r) => s + r[3], 0),
    lost: rows.reduce((s, r) => s + r[4], 0),
    first: rows[0][0],
    last: rows[rows.length - 1][0],
  };
}

interface AtlantisTotals {
  tournaments: number;
  launches: number;
  qredits: number | null;
  factions: string[];
  first: string;
  last: string;
}

export function atlantisTotals(player: Player): AtlantisTotals | null {
  const rows = player.atlantis;
  if (!rows?.length) return null;
  const qredits = rows.filter((r) => r[6] !== null);
  const months = rows.map((r) => r[0]).sort();
  return {
    tournaments: new Set(months).size,
    launches: rows.reduce((s, r) => s + r[2], 0),
    qredits: qredits.length ? qredits.reduce((s, r) => s + r[6]!, 0) : null,
    factions: [...new Set(rows.map((r) => r[1]).filter((f) => f !== "Unconfirmed"))],
    first: months[0],
    last: months[months.length - 1],
  };
}

const monthFmt = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

export function formatMonth(month: string): string {
  return monthFmt.format(new Date(`${month}-01T00:00:00Z`));
}
