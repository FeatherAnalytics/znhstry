"use client";

import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { MultiSeries } from "@/components/charts/MultiSeries";
import { factionColor, factionHex } from "../atlantis/lib";
import { BOARDS, boardDates, formatDay, playerHistory, signed, type BoardHistory, type LeaderboardsPayload, type Standing } from "./lib";

const section: CSSProperties = { padding: "16px 16px 24px", borderTop: "1px solid var(--hairline)", background: "var(--ink-raised)" };
const cell: CSSProperties = { padding: "10px", borderBottom: "1px solid var(--hairline)", whiteSpace: "nowrap" };

function rankChangeText(latest: Standing | null): string {
  if (latest?.isNew) return "new";
  return latest?.rankChange ? signed(latest.rankChange) : "—";
}

function BoardRow({ history: { board, latest, asOf, since } }: { history: BoardHistory }) {
  const dim: CSSProperties = { ...cell, textAlign: "right", color: "var(--text-dim)" };
  const right: CSSProperties = { ...cell, textAlign: "right" };
  return (
    <tr>
      <td style={cell}>{BOARDS.find((b) => b.key === board)?.label ?? board}</td>
      <td className="tabular" style={right}>{latest ? latest.rank : "not listed"}</td>
      <td className="tabular" style={dim}>{rankChangeText(latest)}</td>
      <td className="tabular" style={right}>{latest ? latest.value.toLocaleString("en-US") : "—"}</td>
      <td className="tabular" style={dim}>{latest?.valueChange ? signed(latest.valueChange) : "—"}</td>
      <td className="tabular" style={dim}>{formatDay(asOf)}{since ? `, since ${formatDay(since)}` : ""}</td>
    </tr>
  );
}

function profileStats(level: number | null, status: string | null, rank: string | null, started: string | null): string {
  return [level !== null ? `Level ${level}` : null, status, rank, started ? `started ${formatDay(started)}` : null]
    .filter(Boolean)
    .join(" · ");
}

interface Props {
  data: LeaderboardsPayload;
  playerKey: string;
  onClose: () => void;
}

export default function PlayerPanel({ data, playerKey, onClose }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const history = useMemo(() => playerHistory(data, playerKey), [data, playerKey]);
  const profile = data.players.find((p) => p[0].toLowerCase() === playerKey);

  // The panel renders below the whole table, so without the scroll a click shows no change on screen.
  useEffect(() => {
    root.current?.scrollIntoView({ block: "start" });
  }, [playerKey]);

  if (!profile) return null;
  const [name, level, status, rank, started] = profile;
  const faction = history.map((h) => h.latest?.faction).find(Boolean) ?? null;
  const stats = profileStats(level, status, rank, started);

  return (
    <div ref={root} style={section}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
        <button type="button" onClick={onClose} style={{ color: "var(--text-dim)", cursor: "pointer", fontSize: 16 }} aria-label="Close">✕</button>
        <span className="display" style={{ fontSize: 16 }}>{name}</span>
        {faction ? <span style={{ color: factionColor(faction) }}>{faction}</span> : null}
        {stats ? <span style={{ color: "var(--text-dim)" }}>{stats}</span> : null}
      </div>

      <div style={{ overflowX: "auto", marginBottom: 16 }}>
        <table style={{ borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr>
              <th className="eyebrow" style={{ ...cell, textAlign: "left" }}>Board</th>
              <th className="eyebrow tabular" style={{ ...cell, textAlign: "right" }}>Rank</th>
              <th className="eyebrow tabular" style={{ ...cell, textAlign: "right" }}>Moved</th>
              <th className="eyebrow tabular" style={{ ...cell, textAlign: "right" }}>Value</th>
              <th className="eyebrow tabular" style={{ ...cell, textAlign: "right" }}>Gained</th>
              <th className="eyebrow tabular" style={{ ...cell, textAlign: "right" }}>As of</th>
            </tr>
          </thead>
          <tbody>
            {history.map((h) => <BoardRow key={h.board} history={h} />)}
          </tbody>
        </table>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))", gap: "0 24px" }}>
      {history.map(({ board, values }) => {
        const meta = BOARDS.find((b) => b.key === board);
        const x = boardDates(data, board).map((d) => Date.parse(data.dates[d] + "T00:00:00Z") / 1000);
        return (
          <div key={board} style={{ marginBottom: 12 }}>
            <MultiSeries
              x={x}
              series={[{ label: meta?.label ?? board, color: factionHex(faction ?? ""), values }]}
              title={meta?.label ?? board}
              subtitle={meta?.subtitle}
              labelOf={(t) => formatDay(new Date(t * 1000).toISOString().slice(0, 10))}
              height={150}
            />
          </div>
        );
      })}
      </div>
    </div>
  );
}
