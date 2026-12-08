"use client";

import { useMemo, useState, type CSSProperties } from "react";
import { factionColor, FACTION_ORDER } from "../atlantis/lib";
import { signed, type Standing } from "./lib";

const cell: CSSProperties = { padding: "12px 10px", borderBottom: "1px solid var(--hairline)", whiteSpace: "nowrap" };
const th: CSSProperties = { ...cell, position: "sticky", top: 0, background: "var(--ink-raised)" };
const filterButton: CSSProperties = { ...cell, cursor: "pointer", border: "1px solid var(--hairline-bright)", borderRadius: 3 };

function RankChange({ s }: { s: Standing }) {
  if (s.isNew) return <span style={{ color: "var(--gold)" }}>new</span>;
  if (s.rankChange === null || s.rankChange === 0) return <span style={{ color: "var(--text-dim)" }}>—</span>;
  const up = s.rankChange > 0;
  return <span style={{ color: up ? "var(--swarm)" : "var(--legion)" }}>{up ? "▲" : "▼"} {Math.abs(s.rankChange)}</span>;
}

function ValueChange({ s }: { s: Standing }) {
  if (s.valueChange === null) return <span style={{ color: "var(--text-dim)" }}>—</span>;
  const color = s.valueChange > 0 ? "var(--swarm)" : s.valueChange < 0 ? "var(--legion)" : "var(--text-dim)";
  return <span style={{ color }}>{s.valueChange === 0 ? "0" : signed(s.valueChange)}</span>;
}

export default function BoardTable({ rows, onPlayerClick }: { rows: Standing[]; onPlayerClick: (name: string) => void }) {
  const [faction, setFaction] = useState<string | null>(null);
  const shown = useMemo(() => (faction ? rows.filter((r) => r.faction === faction) : rows), [rows, faction]);

  return (
    <div>
      <div style={{ display: "flex", gap: 6, marginBottom: 12, flexWrap: "wrap" }}>
        <button type="button" onClick={() => setFaction(null)} style={{ ...filterButton, background: !faction ? "var(--hairline)" : "transparent", color: "var(--text)" }}>
          All
        </button>
        {FACTION_ORDER.map((f) => (
          <button key={f} type="button" onClick={() => setFaction(faction === f ? null : f)} style={{ ...filterButton, background: faction === f ? "var(--hairline)" : "transparent", color: factionColor(f) }}>
            {f}
          </button>
        ))}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 12, width: "100%" }}>
          <thead>
            <tr>
              <th className="eyebrow tabular" style={{ ...th, textAlign: "right" }}>Rank</th>
              <th className="eyebrow" style={{ ...th, textAlign: "right" }} title="Places moved since the previous reading shown">Moved</th>
              <th className="eyebrow" style={{ ...th, textAlign: "left" }}>Player</th>
              <th className="eyebrow" style={{ ...th, textAlign: "left" }}>Faction</th>
              <th className="eyebrow tabular" style={{ ...th, textAlign: "right" }}>Value</th>
              <th className="eyebrow tabular" style={{ ...th, textAlign: "right" }} title="Change in value since the previous reading shown">Gained</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.name}>
                <td className="tabular" style={{ ...cell, textAlign: "right" }}>{r.rank}</td>
                <td className="tabular" style={{ ...cell, textAlign: "right" }}><RankChange s={r} /></td>
                <td style={cell}>
                  <button type="button" onClick={() => onPlayerClick(r.name)} style={{ padding: 0, color: "var(--text)", cursor: "pointer" }}>{r.name}</button>
                </td>
                <td style={cell}>
                  {r.faction ? (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: factionColor(r.faction) }} />
                      {r.faction}
                    </span>
                  ) : "—"}
                </td>
                <td className="tabular" style={{ ...cell, textAlign: "right" }}>{r.value.toLocaleString("en-US")}</td>
                <td className="tabular" style={{ ...cell, textAlign: "right" }}><ValueChange s={r} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
