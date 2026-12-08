"use client";

import { useMemo, useState, type CSSProperties } from "react";
import {
  rollingHourRates,
  factionColor,
  FACTION_ORDER,
  type MonthPayload,
} from "./lib";
import { compactNumber } from "@/lib/number";

interface Props {
  month: MonthPayload;
  obsTimestamps: number[];
  onPlayerClick: (faction: string, name: string) => void;
}

interface Row {
  faction: string;
  name: string;
  launches: number;
  bestHr: number | null;
  tm: boolean;
  wm: boolean;
  qredits: number;
}

type SortCol = "launches" | "bestHr" | "qredits";

const cellStyle: CSSProperties = {
  padding: "12px 10px",
  borderBottom: "1px solid var(--hairline)",
  whiteSpace: "nowrap",
};

const thStyle: CSSProperties = {
  ...cellStyle,
  position: "sticky" as const,
  top: 0,
  background: "var(--ink-raised)",
  cursor: "pointer",
};

function lastNonNull(arr: (number | null)[]): number {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] !== null) return i;
  }
  return -1;
}

function lastBool(arr: (boolean | null)[], idx: number): boolean {
  return idx >= 0 ? (arr[idx] ?? false) : false;
}

function playerToRow(faction: string, name: string, data: MonthPayload["players"][""][""], obsTs: number[]): Row {
  const lastIdx = lastNonNull(data.launches);
  const launches = lastIdx >= 0 ? (data.launches[lastIdx] ?? 0) : 0;
  const hourRates = rollingHourRates(data.launches, obsTs).filter((r): r is number => r !== null);
  return {
    faction,
    name,
    launches,
    bestHr: hourRates.length > 0 ? Math.max(0, ...hourRates) : null,
    tm: lastBool(data.tm, lastIdx),
    wm: lastBool(data.wm, lastIdx),
    qredits: data.qredits ?? 0,
  };
}

function buildRows(month: MonthPayload, obsTs: number[]): Row[] {
  const rows: Row[] = [];
  for (const faction of FACTION_ORDER) {
    const players = month.players[faction];
    if (!players) continue;
    for (const [name, data] of Object.entries(players)) {
      rows.push(playerToRow(faction, name, data, obsTs));
    }
  }
  return rows;
}

export default function Leaderboard({ month, obsTimestamps, onPlayerClick }: Props) {
  const [filter, setFilter] = useState<string | null>(null);
  const [sortCol, setSortCol] = useState<SortCol>("launches");
  const [sortAsc, setSortAsc] = useState(false);

  const rows = useMemo(() => buildRows(month, obsTimestamps), [month, obsTimestamps]);

  const sorted = useMemo(() => {
    const filtered = filter ? rows.filter((r) => r.faction === filter) : rows;
    return [...filtered].sort((a, b) => {
      const diff = ((a[sortCol] as number | null) ?? -1) - ((b[sortCol] as number | null) ?? -1);
      return sortAsc ? diff : -diff;
    });
  }, [rows, filter, sortCol, sortAsc]);

  const toggleSort = (col: SortCol) => {
    if (col === sortCol) setSortAsc(!sortAsc);
    else { setSortCol(col); setSortAsc(false); }
  };

  const arrow = (col: SortCol) => (col === sortCol ? (sortAsc ? " ▲" : " ▼") : "");

  return (
    <div>
      <div className="display" style={{ fontSize: 13, marginBottom: 10 }}>Leaderboard</div>
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
        <button
          type="button"
          onClick={() => setFilter(null)}
          style={{ ...cellStyle, cursor: "pointer", background: !filter ? "var(--hairline)" : "transparent", border: "1px solid var(--hairline-bright)", borderRadius: 3, color: "var(--text)" }}
        >
          All
        </button>
        {FACTION_ORDER.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(filter === f ? null : f)}
            style={{ ...cellStyle, cursor: "pointer", background: filter === f ? "var(--hairline)" : "transparent", border: "1px solid var(--hairline-bright)", borderRadius: 3, color: factionColor(f) }}
          >
            {f}
          </button>
        ))}
      </div>

      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 12, width: "100%" }}>
          <thead>
            <tr>
              <th className="eyebrow" style={{ ...thStyle, textAlign: "left" }}>Player</th>
              <th className="eyebrow" style={{ ...thStyle, textAlign: "left" }}>Faction</th>
              <th className="eyebrow tabular" style={{ ...thStyle, textAlign: "right" }} aria-sort={sortCol === "launches" ? (sortAsc ? "ascending" : "descending") : "none"}><button type="button" onClick={() => toggleSort("launches")} style={{ padding: 0 }}>Launches{arrow("launches")}</button></th>
              <th className="eyebrow tabular" style={{ ...thStyle, textAlign: "right" }} aria-sort={sortCol === "bestHr" ? (sortAsc ? "ascending" : "descending") : "none"}><button type="button" onClick={() => toggleSort("bestHr")} style={{ padding: 0 }}>Best 60 min{arrow("bestHr")}</button></th>
              <th className="eyebrow" style={{ ...thStyle, textAlign: "center" }} title="Tournament Million Kills: 1,000,000+ kills in the current tournament (atlantis-gold badge)">Tournament 1M</th>
              <th className="eyebrow" style={{ ...thStyle, textAlign: "center" }} title="Weekly Million Kills: 1,000,000+ kills this week outside the tournament, weeks start 00:00 UTC Sunday (gold-star badge)">Weekly 1M</th>
              <th className="eyebrow tabular" style={{ ...thStyle, textAlign: "right" }} aria-sort={sortCol === "qredits" ? (sortAsc ? "ascending" : "descending") : "none"}><button type="button" onClick={() => toggleSort("qredits")} style={{ padding: 0 }}>Qredits{arrow("qredits")}{!month.is_finished ? " (est.)" : ""}</button></th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={`${r.faction}:${r.name}`}>
                <td style={cellStyle}><button type="button" onClick={() => onPlayerClick(r.faction, r.name)} style={{ padding: 0, color: "var(--text)", cursor: "pointer" }}>{r.name}</button></td>
                <td style={cellStyle}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: factionColor(r.faction) }} />
                    {r.faction}
                  </span>
                </td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.launches.toLocaleString("en-US")}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.bestHr != null ? Math.round(r.bestHr).toLocaleString("en-US") : "—"}</td>
                <td style={{ ...cellStyle, textAlign: "center" }}>{r.tm ? "★" : ""}</td>
                <td style={{ ...cellStyle, textAlign: "center" }}>{r.wm ? "★" : ""}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{compactNumber(r.qredits)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="compact-footnote eyebrow" style={{ color: "var(--text-dim)", marginTop: 6, fontSize: 9 }}>
        ★ Tournament 1M = 1M kills this tournament · Weekly 1M = 1M kills this week (Sun–Sun)
      </span>
    </div>
  );
}
