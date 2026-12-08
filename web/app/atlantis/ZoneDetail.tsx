"use client";

import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { MultiSeries, type Series } from "@/components/charts/MultiSeries";
import {
  formatObs,
  factionColor,
  factionHex,
  holderOf,
  FACTION_ORDER,
  type MonthPayload,
} from "./lib";
import { compactNumber } from "@/lib/number";

interface Props {
  zoneKey: string;
  month: MonthPayload;
  obsTimestamps: number[];
  onClose: () => void;
}

const section: CSSProperties = {
  padding: "16px 16px 24px",
  borderTop: "1px solid var(--hairline)",
  background: "var(--ink-raised)",
};

const cellStyle: CSSProperties = {
  padding: "8px 10px",
  borderBottom: "1px solid var(--hairline)",
  whiteSpace: "nowrap",
};

interface Delta {
  index: number;
  prevIndex: number;
  legion: number;
  swarm: number;
  faceless: number;
}

function computeDeltas(
  legion: (number | null)[],
  swarm: (number | null)[],
  faceless: (number | null)[],
): Delta[] {
  const result: Delta[] = [];
  let prev = -1;
  for (let i = 0; i < legion.length; i++) {
    if (legion[i] === null && swarm[i] === null && faceless[i] === null) continue;
    if (prev >= 0) {
      result.push({
        index: i,
        prevIndex: prev,
        legion: (legion[i] ?? 0) - (legion[prev] ?? 0),
        swarm: (swarm[i] ?? 0) - (swarm[prev] ?? 0),
        faceless: (faceless[i] ?? 0) - (faceless[prev] ?? 0),
      });
    }
    prev = i;
  }
  return result;
}

function deltaCell(value: number, faction: string): CSSProperties {
  return {
    ...cellStyle,
    textAlign: "right" as const,
    color: value < 0 ? "var(--legion)" : value > 0 ? factionColor(faction) : "var(--text-dim)",
  };
}

function formatDelta(n: number): string {
  if (n > 0) return `+${compactNumber(n)}`;
  if (n < 0) return `−${compactNumber(Math.abs(n))}`;
  return "0";
}

export default function ZoneDetail({ zoneKey, month, obsTimestamps, onClose }: Props) {
  const data = month.zones[zoneKey];
  const root = useRef<HTMLDivElement>(null);

  // This renders below the whole zone list, so without the scroll a click on a
  // row shows no change on screen.
  useEffect(() => {
    root.current?.scrollIntoView({ block: "start" });
  }, [zoneKey]);

  const series: Series[] = useMemo(
    () =>
      data
        ? FACTION_ORDER.map((f) => ({
            label: f,
            color: factionHex(f),
            values: data[f.toLowerCase() as "legion" | "swarm" | "faceless"],
          }))
        : [],
    [data],
  );

  const deltas = useMemo(
    () => (data ? computeDeltas(data.legion, data.swarm, data.faceless) : []),
    [data],
  );

  const deltaSeries: Series[] = useMemo(
    () =>
      series.map((s) => {
        const key = s.label.toLowerCase() as "legion" | "swarm" | "faceless";
        const values: (number | null)[] = new Array(obsTimestamps.length).fill(null);
        for (const d of deltas) values[d.index] = d[key];
        return { ...s, values };
      }),
    [series, deltas, obsTimestamps.length],
  );

  if (!data) return null;

  const lastIdx = month.observations.length - 1;
  const holder = holderOf(data, lastIdx);

  return (
    <div ref={root} style={section}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 12 }}>
        <button type="button" onClick={onClose} style={{ color: "var(--text-dim)", cursor: "pointer", background: "none", border: "none", fontSize: 16 }}>✕</button>
        <span className="display" style={{ fontSize: 16 }}>{zoneKey}</span>
        <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{data.name}</span>
        {data.cubes_allowed ? <span style={{ color: "var(--text-dim)", fontSize: 10 }}>cubes</span> : null}
        {holder ? (
          <span style={{ color: factionColor(holder), fontSize: 12 }}>{holder}</span>
        ) : null}
      </div>

      <div className="chart-pairs">
        <div>
          <div className="display" style={{ fontSize: 11, marginBottom: 4 }}>Zone counts</div>
          <MultiSeries x={obsTimestamps} series={series} title="" labelOf={formatObs} />
        </div>
        {deltas.length > 0 ? (
          <div>
            <div className="display" style={{ fontSize: 11, marginBottom: 4 }}>Bot count delta</div>
            <MultiSeries x={obsTimestamps} series={deltaSeries} title="" labelOf={formatObs} signed />
          </div>
        ) : null}
      </div>

      {deltas.length > 0 ? (
        <>
          <div className="display" style={{ fontSize: 11, marginBottom: 4, marginTop: 16 }}>Changes per interval</div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ borderCollapse: "collapse", fontSize: 12, width: "100%" }}>
              <thead>
                <tr>
                  <th className="eyebrow" style={{ ...cellStyle, textAlign: "left" }}>Time</th>
                  <th className="eyebrow" style={{ ...cellStyle, textAlign: "right", color: "var(--legion)" }}>Legion</th>
                  <th className="eyebrow" style={{ ...cellStyle, textAlign: "right", color: "var(--swarm)" }}>Swarm</th>
                  <th className="eyebrow" style={{ ...cellStyle, textAlign: "right", color: "var(--faceless)" }}>Faceless</th>
                </tr>
              </thead>
              <tbody>
                {deltas.map((d) => (
                  <tr key={d.index}>
                    <td className="tabular" style={{ ...cellStyle, color: "var(--text-dim)" }}>{formatObs(obsTimestamps[d.index])}</td>
                    <td className="tabular" style={deltaCell(d.legion, "Legion")}>{formatDelta(d.legion)}</td>
                    <td className="tabular" style={deltaCell(d.swarm, "Swarm")}>{formatDelta(d.swarm)}</td>
                    <td className="tabular" style={deltaCell(d.faceless, "Faceless")}>{formatDelta(d.faceless)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <ZoneBattleReports zoneKey={zoneKey} month={month} />
    </div>
  );
}

const btCell: CSSProperties = { padding: "12px 10px", borderBottom: "1px solid var(--hairline)", whiteSpace: "nowrap" as const };
const btDateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function ZoneBattleReports({ zoneKey, month }: { zoneKey: string; month: MonthPayload }) {
  if (!month.battles) return null;

  const rows: { day: string; rank: number; player: string; launches: number; killed: number; lost: number }[] = [];
  for (const [day, zones] of Object.entries(month.battles)) {
    const players = zones[zoneKey];
    if (!players) continue;
    for (let i = 0; i < players.length; i++) {
      const [player, launches, killed, lost] = players[i];
      rows.push({ day, rank: i + 1, player, launches, killed, lost });
    }
  }
  if (rows.length === 0) return null;

  return (
    <div style={{ marginTop: 16 }}>
      <div className="display" style={{ fontSize: 11, marginBottom: 6 }}>Battle reports</div>
      <div style={{ color: "var(--text-dim)", fontSize: 10, marginBottom: 6 }}>
        {"QONQR's daily battle reports, top 50 players per zone"}
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 12, width: "100%" }}>
          <thead>
            <tr>
              <th className="eyebrow" style={{ ...btCell, textAlign: "left" }}>Date</th>
              <th className="eyebrow tabular" style={{ ...btCell, textAlign: "right" }}>Rank</th>
              <th className="eyebrow" style={{ ...btCell, textAlign: "left" }}>Player</th>
              <th className="eyebrow tabular" style={{ ...btCell, textAlign: "right" }}>Launches</th>
              <th className="eyebrow tabular" style={{ ...btCell, textAlign: "right" }}>Killed</th>
              <th className="eyebrow tabular" style={{ ...btCell, textAlign: "right" }}>Lost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.day}:${r.rank}:${r.player}`}>
                <td style={btCell}>{btDateFmt.format(new Date(r.day + "T00:00:00Z"))}</td>
                <td className="tabular" style={{ ...btCell, textAlign: "right" }}>{r.rank}</td>
                <td style={btCell}>{r.player}</td>
                <td className="tabular" style={{ ...btCell, textAlign: "right" }}>{r.launches.toLocaleString("en-US")}</td>
                <td className="tabular" style={{ ...btCell, textAlign: "right" }}>{r.killed.toLocaleString("en-US")}</td>
                <td className="tabular" style={{ ...btCell, textAlign: "right" }}>{r.lost.toLocaleString("en-US")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
