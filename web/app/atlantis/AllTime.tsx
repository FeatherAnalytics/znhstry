"use client";

import { Fragment, useMemo, useState, useEffect, useRef, useCallback, type CSSProperties, type ReactNode } from "react";
import { useChartHover, useBarHover } from "./useChartHover";
import { useWidth, YearLabels } from "./chartUtils";
import { useSearchParams, useRouter } from "next/navigation";
import { BASE } from "@/lib/dataOrigin";
import { FACTIONS as FACTION_DEFS } from "@/components/charts/palette";
import {
  factionColor,
  factionHex,
  fetchPlayersDetail,
  STALE_DATA_NOTICE,
  TOP_THREE_UNORDERED,
  placeLabel,
  placeColor,
  type AtlantisIndex,
  type AllTimePlayer,
  type FactionDetail,
  type PlayerMonthRow,
} from "./lib";
import { compactNumber } from "@/lib/number";

const FACTION_ORDER = FACTION_DEFS.map(f => f.label);

interface Props {
  index: AtlantisIndex;
}

type SortCol = "launches" | "tournaments" | "top_three" | "first_place" | "second_place" | "third_place" | "qredits";

const cellStyle: CSSProperties = {
  padding: "12px 10px",
  borderBottom: "1px solid var(--hairline)",
  whiteSpace: "nowrap",
};

const ARROW_SLOT: CSSProperties = { display: "inline-block", width: 12, textAlign: "center" };

const thStyle: CSSProperties = {
  ...cellStyle,
  position: "sticky" as const,
  top: 0,
  background: "var(--ink)",
  cursor: "pointer",
  userSelect: "none",
};

const section: CSSProperties = { padding: "16px 16px 24px" };

function FactionsCell({ factions, unattributed }: { factions: Record<string, FactionDetail>; unattributed: number }) {
  const entries = Object.entries(factions).sort(([, a], [, b]) => b.launches - a.launches);
  if (entries.length === 0) {
    return <span style={{ color: "var(--text-dim)", fontStyle: "italic", fontSize: 11 }}>not yet attributed</span>;
  }
  const parts = entries.map(([f, d]) => `${f}: ${d.launches.toLocaleString("en-US")}`);
  if (unattributed > 0) parts.push(`+ ${unattributed.toLocaleString("en-US")} not yet attributed`);
  return (
    <span style={{ display: "inline-flex", gap: 3 }} title={parts.join(", ")}>
      {entries.map(([f]) => (
        <span key={f} style={{ width: 8, height: 8, borderRadius: 2, background: factionColor(f) }} />
      ))}
    </span>
  );
}

type DetailSort = "month" | "launches" | "kills" | "lost" | "place" | "qredits";
const DETAIL_COL_INDEX: Record<Exclude<DetailSort, "month">, number> = { launches: 2, kills: 3, lost: 4, qredits: 6, place: 8 };

/** Lower is better; a finish of unknown order ranks behind a known third. */
function placeOrder(place: number | null | undefined): number | null {
  if (place == null) return null;
  return place === TOP_THREE_UNORDERED ? 3.5 : place;
}

function bestPlaceByMonth(rows: PlayerMonthRow[]): Map<string, number> {
  const best = new Map<string, number>();
  for (const r of rows) {
    const order = placeOrder(r[8]);
    if (order == null) continue;
    const prev = best.get(r[0]);
    if (prev == null || order < (placeOrder(prev) ?? Infinity)) best.set(r[0], r[8] as number);
  }
  return best;
}

function PlayerDetail({ name, player, onClose }: { name: string; player: AllTimePlayer | undefined; onClose: () => void }) {
  const [data, setData] = useState<PlayerMonthRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [factionFilter, setFactionFilter] = useState<string | null>(null);
  const [detailSort, setDetailSort] = useState<DetailSort>("month");
  const [detailAsc, setDetailAsc] = useState(false);

  useEffect(() => {
    let live = true;
    fetchPlayersDetail(BASE).then(
      (all) => { if (live) setData(all[name] ?? []); },
      () => { if (live) setData([]); },
    ).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [name]);

  if (loading) return <div style={{ padding: 16, color: "var(--text-dim)" }}>Loading player…</div>;
  if (!data || data.length === 0) return <div style={{ padding: 16, color: "var(--text-dim)" }}>No data for {name}.</div>;

  const factions = [...new Set(data.map(r => r[1]))].filter(f => f !== "Unconfirmed");
  const filtered = factionFilter ? data.filter(r => r[1] === factionFilter) : data;
  const sorted = sortDetailRows(filtered, detailSort, detailAsc);

  const toggleDetailSort = (col: DetailSort) => {
    if (col === detailSort) setDetailAsc(!detailAsc);
    else { setDetailSort(col); setDetailAsc(false); }
  };
  const dArrow = (col: DetailSort) => <span style={ARROW_SLOT}>{col === detailSort ? (detailAsc ? "▲" : "▼") : ""}</span>;

  return (
    <div style={{ borderTop: "2px solid var(--hairline-bright)", padding: "16px 16px 24px" }}>
      <PlayerDetailHeader
        player={{ name, factions }}
        filter={{ value: factionFilter, onChange: f => setFactionFilter(factionFilter === f ? null : f) }}
        onClose={onClose}
      />
      <PlayerDetailCharts rows={data} player={player} />
      <PlayerDetailTable rows={sorted} detailSort={detailSort} toggleDetailSort={toggleDetailSort} dArrow={dArrow} />
    </div>
  );
}

function sortDetailRows(rows: PlayerMonthRow[], col: DetailSort, asc: boolean): PlayerMonthRow[] {
  return [...rows].sort((a, b) => {
    if (col === "month") {
      return asc ? a[0].localeCompare(b[0]) : b[0].localeCompare(a[0]);
    }
    const ci = DETAIL_COL_INDEX[col];
    // Negated so the default descending sort puts 1st at the top.
    const key = (r: PlayerMonthRow) => {
      if (col !== "place") return r[ci] as number | null;
      const order = placeOrder(r[8]);
      return order == null ? null : -order;
    };
    const av = key(a);
    const bv = key(b);
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return asc ? av - bv : bv - av;
  });
}

function FactionBreakdown({ data, always = false }: { data: PlayerMonthRow[]; always?: boolean }) {
  const totals: Record<string, { launches: number; kills: number; tournaments: number; qredits: number }> = {};
  const months: Record<string, Set<string>> = {};
  for (const r of data) {
    const f = r[1];
    if (!totals[f]) { totals[f] = { launches: 0, kills: 0, tournaments: 0, qredits: 0 }; months[f] = new Set(); }
    totals[f].launches += r[2];
    totals[f].kills += r[3];
    if (!months[f].has(r[0])) { totals[f].tournaments++; months[f].add(r[0]); }
    totals[f].qredits += (r[6] ?? 0);
  }
  const entries = Object.entries(totals).sort(([, a], [, b]) => b.launches - a.launches);
  // One faction says nothing on its own, but beside another player's breakdown it is the comparison.
  if (entries.length <= 1 && !always) return null;
  const grand = entries.reduce((s, [, d]) => ({ launches: s.launches + d.launches, kills: s.kills + d.kills, tournaments: s.tournaments + d.tournaments, qredits: s.qredits + d.qredits }), { launches: 0, kills: 0, tournaments: 0, qredits: 0 });

  return (
    <div style={{ marginBottom: 12 }}>
      <table style={{ borderCollapse: "collapse", fontSize: 11 }}>
        <thead>
          <tr>
            <th className="eyebrow" style={{ ...cellStyle, padding: "4px 8px", textAlign: "left" }}>Faction</th>
            <th className="eyebrow tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>Launches</th>
            <th className="eyebrow tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>Tournaments</th>
            <th className="eyebrow tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>Qredits</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(([f, d]) => (
            <tr key={f}>
              <td style={{ ...cellStyle, padding: "4px 8px", color: factionColor(f) }}>{f === "Unconfirmed" ? "Not yet attributed" : f}</td>
              <td className="tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>{d.launches.toLocaleString("en-US")}</td>
              <td className="tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>{d.tournaments}</td>
              <td className="tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>{d.qredits > 0 ? compactNumber(d.qredits) : "—"}</td>
            </tr>
          ))}
          <tr style={{ fontWeight: 600 }}>
            <td style={{ ...cellStyle, padding: "4px 8px" }}>Total</td>
            <td className="tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>{grand.launches.toLocaleString("en-US")}</td>
            <td className="tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>{grand.tournaments}</td>
            <td className="tabular" style={{ ...cellStyle, padding: "4px 8px", textAlign: "right" }}>{grand.qredits > 0 ? compactNumber(grand.qredits) : "—"}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

interface MonthVal { month: string; value: number }

function barHeight(v: number, max: number, h: number): number {
  return v > 0 ? (v / max) * (h - 14) : 0;
}

function median(nums: number[]): number {
  const sorted = nums.filter(v => v > 0).sort((a, b) => a - b);
  return sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 0;
}

function yearGap(m: string): number { return m.endsWith("-01") ? 4 : 0; }

interface FactionMonthVal { month: string; total: number; byFaction: Record<string, number> }

function FactionBarChart(props: { data: FactionMonthVal[]; label: string; allMonths: string[]; podium: Map<string, number>; max?: number }) {
  const months = props.allMonths;
  const bar = useBarHover(months.length);

  if (props.data.length === 0) return null;
  const valMap = new Map(props.data.map(d => [d.month, d]));
  const maxV = props.max ?? Math.max(...props.data.map(d => d.total), 1);
  const medianV = median(props.data.map(d => d.total));
  const h = 240;
  const maxBarW = 20;
  const hm = bar.index != null ? months[bar.index] : null;
  const hd = hm ? valMap.get(hm) : null;
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <span className="eyebrow" style={{ fontSize: 10 }}>{props.label}</span>
        <span className="tabular" style={{ fontSize: 9, color: "var(--text-dim)" }}>{compactNumber(maxV)}</span>
      </div>
      <div style={{ position: "relative" }}>
        <div style={{ position: "absolute", top: `${((maxV - medianV) / maxV) * (h - 14)}px`, left: 0, right: 0, borderTop: "1px dashed var(--hairline)", pointerEvents: "none" }}>
          <span className="tabular" style={{ fontSize: 9, color: "var(--text-dim)", position: "absolute", left: 0, top: -8, background: "var(--ink)", padding: "0 4px", borderRadius: 2 }}>median {compactNumber(medianV)}</span>
        </div>
        <div ref={bar.ref} {...bar.handlers}
          style={{ display: "flex", alignItems: "flex-end", gap: 1, height: h }}>
          {months.map((m, i) => {
            const entry = valMap.get(m);
            const total = entry?.total ?? 0;
            const placed = props.podium.has(m);
            const base = props.podium.size === 0 || placed ? 0.9 : 0.45;
            const opacity = bar.index != null && bar.index !== i ? base * 0.5 : base;
            return (
              <div key={m} style={{ flex: "1 1 0", minWidth: 0, maxWidth: maxBarW, height: "100%", marginLeft: yearGap(m), display: "flex", flexDirection: "column", alignItems: "center" }}>
              <div style={{ width: "100%", height: barHeight(total, maxV, h), marginTop: "auto", display: "flex", flexDirection: "column", borderRadius: 1, overflow: "hidden", flexShrink: 0 }}>
                {entry ? FACTION_ORDER.map(f => {
                  const v = entry.byFaction[f] ?? 0;
                  return v > 0 ? <div key={f} style={{ flex: `${v} 0 0`, background: factionHex(f), opacity }} /> : null;
                }).concat(
                  (() => { const grey = (entry.byFaction["Unconfirmed"] ?? 0); return grey > 0 ? [<div key="grey" style={{ flex: `${grey} 0 0`, background: "#7c8798", opacity }} />] : []; })()
                ) : null}
              </div>
              </div>
            );
          })}
        </div>
      </div>
      {props.podium.size > 0 ? (
        <div style={{ display: "flex", gap: 1, height: 10, marginTop: 3 }}>
          {months.map(m => (
            <div key={m} style={{ flex: "1 1 0", minWidth: 0, maxWidth: maxBarW, marginLeft: yearGap(m), borderRadius: 1,
              background: props.podium.has(m) ? placeColor(props.podium.get(m)) : "transparent" }} />
          ))}
        </div>
      ) : null}
      <YearLabels months={months} maxBarW={maxBarW} />
      <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2, minHeight: 16 }}>
        {hd ? (
          <>
            <span style={{ fontWeight: 600 }}>{hm}</span>: {hd.total.toLocaleString("en-US")}
            {hm && props.podium.has(hm) ? <span style={{ marginLeft: 6, color: placeColor(props.podium.get(hm)), fontWeight: 600 }}>{placeLabel(props.podium.get(hm))}</span> : null}
            {FACTION_ORDER.map(f => {
              const v = hd.byFaction[f];
              return v ? <span key={f} style={{ marginLeft: 6, color: factionHex(f) }}>{compactNumber(v)}</span> : null;
            })}
            {hd.byFaction["Unconfirmed"] ? <span style={{ marginLeft: 6, color: "#7c8798" }}>{compactNumber(hd.byFaction["Unconfirmed"])}</span> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}


function CumulativeLine({ data, label, allMonths, max }: { data: MonthVal[]; label: string; allMonths?: string[]; max?: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const w = useWidth(containerRef);
  const months = allMonths ?? data.map(d => d.month);
  const step = w / Math.max(months.length - 1, 1);
  const { hover, handlers } = useChartHover(months.length, step);

  if (data.length < 2) return null;
  const valMap = new Map(data.map(d => [d.month, d.value]));
  let cumMax = 0;
  const cumVals = months.map(m => { cumMax += valMap.get(m) ?? 0; return cumMax; });
  const top = max ?? cumMax;
  const yOf = (v: number) => 4 + ph - (v / top) * ph;
  const h = 240;
  const ph = h - 18;
  const pts = cumVals.flatMap((v, i) => (v > 0 ? [`${i * step},${yOf(v)}`] : [])).join(" ");
  // The player's own halfway point, even on an axis shared with another player.
  const halfY = yOf(cumMax / 2);

  return (
    <div style={{ flex: 1, minWidth: 0 }} ref={containerRef}>
      <div className="eyebrow" style={{ fontSize: 10, marginBottom: 2 }}>{label}</div>
      <div style={{ position: "relative" }}>
        <svg width={w} height={h} style={{ display: "block" }} {...handlers}>
          <line x1={0} x2={w} y1={halfY} y2={halfY} stroke="var(--hairline)" strokeWidth={1} strokeDasharray="3,3" />
          {/* Below a shared axis's top, the player's own total is no longer the top label, so it gets a line. */}
          {cumMax < top ? <line x1={0} x2={w} y1={yOf(cumMax)} y2={yOf(cumMax)} stroke="var(--hairline)" strokeWidth={1} strokeDasharray="3,3" /> : null}
          <polyline points={pts} fill="none" stroke="var(--text)" strokeWidth={1.5} opacity={0.8} />
          {(() => {
            const halfTarget = cumMax / 2;
            for (let i = 0; i < cumVals.length; i++) {
              if (cumVals[i] >= halfTarget) {
                const cx = i * step;
                return (
                  <g>
                    <line x1={cx} x2={cx} y1={yOf(halfTarget)} y2={4 + ph} stroke="var(--text)" strokeWidth={0.5} opacity={0.4} />
                    <circle cx={cx} cy={yOf(halfTarget)} r={2.5} fill="var(--text)" opacity={0.8} />
                  </g>
                );
              }
            }
            return null;
          })()}
          {hover ? (
            <>
              <line x1={hover.x} x2={hover.x} y1={0} y2={h} stroke="var(--text-dim)" strokeWidth={1} opacity={0.3} />
              <circle cx={hover.x} cy={yOf(cumVals[hover.index])} r={3} fill="var(--text)" />
            </>
          ) : null}
        </svg>
        <span className="tabular" style={{ position: "absolute", left: 0, top: 0, fontSize: 9, color: "var(--text-dim)" }}>{compactNumber(top)}</span>
        <span className="tabular" style={{ position: "absolute", left: 0, top: `${(halfY / h) * 100}%`, fontSize: 9, color: "var(--text-dim)" }}>{compactNumber(cumMax / 2)}</span>
        {cumMax < top ? (
          // Above its line, as the median's label is; the halfway label hangs below its own, so close totals never collide.
          <span className="tabular" style={{ position: "absolute", left: 0, top: yOf(cumMax) - 10, fontSize: 9, color: "var(--text-dim)", background: "var(--ink)", padding: "0 4px", borderRadius: 2 }}>total {compactNumber(cumMax)}</span>
        ) : null}
      </div>
      <YearLabels months={months} />
      <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2, minHeight: 16 }}>{hover ? <><span style={{ fontWeight: 600 }}>{months[hover.index]}</span>: {cumVals[hover.index].toLocaleString("en-US")}</> : null}</div>
    </div>
  );
}

export type Podium = Pick<AllTimePlayer, "top_three" | "first_place" | "second_place" | "third_place">;

function yearCounts(rows: PlayerMonthRow[]): { year: string; count: number }[] {
  const yrs: Record<string, number> = {};
  for (const m of new Set(rows.map(r => r[0]))) { const y = m.slice(0, 4); yrs[y] = (yrs[y] ?? 0) + 1; }
  return Object.entries(yrs).sort(([a], [b]) => a.localeCompare(b)).map(([y, c]) => ({ year: y, count: c }));
}

function PlacementBars({ player, max }: { player: Podium; max?: number }) {
  // Beside another player's podium, an empty one is the comparison, so it still draws.
  if (player.top_three === 0 && max === undefined) return null;
  const places = [
    { label: "1st", count: player.first_place, color: placeColor(1) },
    { label: "2nd", count: player.second_place, color: placeColor(2) },
    { label: "3rd", count: player.third_place, color: placeColor(3) },
  ];
  const unordered = player.top_three - places.reduce((s, p) => s + p.count, 0);
  const maxC = max ?? Math.max(...places.map(p => p.count), 1);
  const h = 160;
  return (
    <div style={{ flex: "0 0 auto" }}>
      <div className="eyebrow" style={{ fontSize: 10, marginBottom: 2 }}>Top 3 finishes</div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: h }}>
        {places.map(p => (
          <div key={p.label} style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 32 }}>
            <span className="tabular" style={{ fontSize: 9, color: "var(--text)" }}>{p.count}</span>
            <div style={{ width: 20, height: p.count > 0 ? (p.count / maxC) * (h - 32) : 0, background: p.color, borderRadius: 1 }} />
            <span className="tabular" style={{ fontSize: 9, color: "var(--text-dim)" }}>{p.label}</span>
          </div>
        ))}
      </div>
      {unordered > 0 ? (
        <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2 }}>+{unordered} top 3, order unknown</div>
      ) : null}
    </div>
  );
}

function YearBars({ data, max }: { data: { year: string; count: number }[]; max?: number }) {
  const currentYear = new Date().getUTCFullYear();
  const allYears: string[] = [];
  for (let y = 2014; y <= currentYear; y++) allYears.push(String(y));
  const bar = useBarHover(allYears.length);
  if (data.length === 0) return null;
  const countMap = new Map(data.map(d => [d.year, d.count]));
  const maxC = max ?? Math.max(...data.map(d => d.count), 1);
  const h = 160;
  return (
    <div style={{ flex: "1 1 320px", minWidth: 320 }}>
      <div className="eyebrow" style={{ fontSize: 10, marginBottom: 2 }}>Tournaments entered per year</div>
      <div ref={bar.ref} {...bar.handlers} style={{ display: "flex", alignItems: "flex-end", gap: 2, height: h }}>
        {allYears.map((y, i) => {
          const c = countMap.get(y) ?? 0;
          return (
            <div key={y} style={{ display: "flex", flexDirection: "column", alignItems: "center", flex: "1 1 0", minWidth: 20, opacity: bar.index != null && bar.index !== i ? 0.4 : 1 }}>
              <div style={{ width: "80%", maxWidth: 20, height: c > 0 ? (c / maxC) * (h - 20) : 0, background: "var(--text-dim)", borderRadius: 1 }} />
              <span className="tabular" style={{ fontSize: 9, color: "var(--text-dim)" }}>{y}</span>
            </div>
          );
        })}
      </div>
      <div style={{ fontSize: 10, color: "var(--text-dim)", marginTop: 2, minHeight: 16 }}>
        {bar.index != null ? (
          <><span style={{ fontWeight: 600 }}>{allYears[bar.index]}</span>: {countMap.get(allYears[bar.index]) ?? 0} tournaments</>
        ) : null}
      </div>
    </div>
  );
}

function buildFactionMonthData(rows: PlayerMonthRow[], field: 2 | 3): FactionMonthVal[] {
  const map: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const m = r[0];
    const f = r[1];
    if (!map[m]) map[m] = {};
    map[m][f] = (map[m][f] ?? 0) + r[field];
  }
  return Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).map(([m, byFaction]) => {
    const total = Object.values(byFaction).reduce((s, v) => s + v, 0);
    return { month: m, total, byFaction };
  });
}

/** Axes shared across players compared side by side, so equal heights mean equal values. */
export interface ChartScale {
  months: string[];
  launches: number;
  kills: number;
  cumLaunches: number;
  cumKills: number;
  perYear: number;
  podium: number;
}

export function sharedScale(players: { rows: PlayerMonthRow[]; podium?: Podium }[]): ChartScale {
  const months = [...new Set(players.flatMap((p) => p.rows.map((r) => r[0])))].sort();
  const monthly = (field: 2 | 3) => players.flatMap((p) => buildFactionMonthData(p.rows, field).map((d) => d.total));
  const total = (field: 2 | 3) => Math.max(1, ...players.map((p) => p.rows.reduce((s, r) => s + r[field], 0)));
  const perYear = players.flatMap((p) => {
    const counts: Record<string, number> = {};
    for (const m of new Set(p.rows.map((r) => r[0]))) counts[m.slice(0, 4)] = (counts[m.slice(0, 4)] ?? 0) + 1;
    return Object.values(counts);
  });
  return {
    months,
    launches: Math.max(1, ...monthly(2)),
    kills: Math.max(1, ...monthly(3)),
    cumLaunches: total(2),
    cumKills: total(3),
    perYear: Math.max(1, ...perYear),
    podium: Math.max(1, ...players.flatMap((p) => (p.podium ? [p.podium.first_place, p.podium.second_place, p.podium.third_place] : []))),
  };
}

function PeakBarChart(props: { data: FactionMonthVal[]; label: string; allMonths: string[]; podium: Map<string, number>; max?: number }) {
  const best = props.data.reduce<FactionMonthVal | null>((a, b) => (b.total > (a?.total ?? 0) ? b : a), null);
  return (
    <div>
      <FactionBarChart {...props} />
      {best ? <div style={{ fontSize: 10, color: "var(--text-dim)" }}>Peak: {best.month} ({compactNumber(best.total)})</div> : null}
    </div>
  );
}

interface ChartItem {
  key: string;
  node: ReactNode;
}

/** One player's detail charts in display order, for a page that lays them out itself. */
export function playerChartItems(rows: PlayerMonthRow[], player: Podium | undefined, scale?: ChartScale): ChartItem[] {
  const launchData = buildFactionMonthData(rows, 2);
  const killData = buildFactionMonthData(rows, 3);
  const podium = bestPlaceByMonth(rows);
  const allMonths = scale?.months ?? launchData.map(d => d.month);
  const launchMV = launchData.map(d => ({ month: d.month, value: d.total }));
  const killMV = killData.map(d => ({ month: d.month, value: d.total }));
  return [
    { key: "factions", node: <FactionBreakdown data={rows} always={scale !== undefined} /> },
    { key: "podium", node: player ? <PlacementBars player={player} max={scale?.podium} /> : null },
    { key: "years", node: <YearBars data={yearCounts(rows)} max={scale?.perYear} /> },
    { key: "launches", node: <PeakBarChart data={launchData} label="Launches" allMonths={allMonths} podium={podium} max={scale?.launches} /> },
    { key: "kills", node: <PeakBarChart data={killData} label="Kills" allMonths={allMonths} podium={podium} max={scale?.kills} /> },
    { key: "cumLaunches", node: <CumulativeLine data={launchMV} label="Cumulative launches" allMonths={allMonths} max={scale?.cumLaunches} /> },
    { key: "cumKills", node: <CumulativeLine data={killMV} label="Cumulative kills" allMonths={allMonths} max={scale?.cumKills} /> },
  ];
}

/** The breakdown, podium and per-year row, then the four monthly charts in a grid. */
function PlayerDetailCharts({ rows, player }: { rows: PlayerMonthRow[]; player: Podium | undefined }) {
  const items = playerChartItems(rows, player);
  const render = (list: ChartItem[]) => list.map((item) => <Fragment key={item.key}>{item.node}</Fragment>);
  return (
    <>
      <div style={{ display: "flex", gap: 16, alignItems: "flex-start", marginBottom: 12, flexWrap: "wrap" }}>
        {render(items.slice(0, 3))}
      </div>
      <div style={{ marginBottom: 16, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))", gap: 16 }}>
        {render(items.slice(3))}
      </div>
    </>
  );
}

interface DetailHeaderProps {
  player: { name: string; factions: string[] };
  filter: { value: string | null; onChange: (f: string) => void };
  onClose: () => void;
}

function PlayerDetailHeader({ player, filter, onClose }: DetailHeaderProps) {
  return (
    <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
      <button type="button" onClick={onClose} style={{ background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer", fontSize: 16 }}>×</button>
      <span className="display" style={{ fontSize: 16 }}>{player.name}</span>
      <button type="button" style={{ padding: 0, fontSize: 12, color: filter.value ? "var(--text-dim)" : "var(--text)", cursor: "pointer" }}
        onClick={() => filter.onChange("")}>All</button>
      {player.factions.map(f => (
        <button type="button" key={f}
          onClick={() => filter.onChange(f)}
          style={{ padding: 0, color: factionColor(f), fontSize: 12, cursor: "pointer", opacity: !filter.value || filter.value === f ? 1 : 0.4 }}
        >{f}</button>
      ))}
    </div>
  );
}

function PlayerDetailTable({ rows, detailSort, toggleDetailSort, dArrow }: {
  rows: PlayerMonthRow[]; detailSort: DetailSort;
  toggleDetailSort: (col: DetailSort) => void; dArrow: (col: DetailSort) => React.ReactNode;
}) {
  const dth: CSSProperties = { ...cellStyle, textAlign: "right" as const, cursor: "pointer", userSelect: "none" as const };
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", fontSize: 12, width: "100%" }}>
        <thead>
          <tr>
            <th className="eyebrow" style={{ ...cellStyle, textAlign: "left", cursor: "pointer", userSelect: "none" }} onClick={() => toggleDetailSort("month")}>Month{dArrow("month")}</th>
            <th className="eyebrow" style={{ ...cellStyle, textAlign: "left" }}>Faction</th>
            <th className="eyebrow tabular" style={dth} onClick={() => toggleDetailSort("place")} title="Top-three finish, from the zones named after players the next month">Place{dArrow("place")}</th>
            <th className="eyebrow tabular" style={dth} onClick={() => toggleDetailSort("launches")}>Launches{dArrow("launches")}</th>
            <th className="eyebrow tabular" style={dth} onClick={() => toggleDetailSort("kills")}>Kills{dArrow("kills")}</th>
            <th className="eyebrow tabular" style={dth} onClick={() => toggleDetailSort("lost")}>Lost{dArrow("lost")}</th>
            <th className="eyebrow tabular" style={dth} onClick={() => toggleDetailSort("qredits")}>Qredits{dArrow("qredits")}</th>
            <th className="eyebrow" style={{ ...cellStyle, textAlign: "left" }}>Source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([month, faction, launches, kills, lost, , qredits, source, place]) => (
            <tr key={`${month}:${faction}`} style={place != null ? { fontWeight: 600, background: "var(--ink-raised)" } : undefined}>
              <td className="tabular" style={cellStyle}>{month}</td>
              <td style={cellStyle}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: factionColor(faction) }} />
                  {faction}
                </span>
              </td>
              <td className="tabular" style={{ ...cellStyle, textAlign: "right", color: place != null ? placeColor(place) : undefined }}>{placeLabel(place) ?? "—"}</td>
              <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{launches.toLocaleString("en-US")}</td>
              <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{kills.toLocaleString("en-US")}</td>
              <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{lost.toLocaleString("en-US")}</td>
              <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{qredits != null && qredits > 0 ? compactNumber(qredits) : "—"}</td>
              <td style={{ ...cellStyle, color: "var(--text-dim)" }}>{source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AllTime({ index }: Props) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const playerParam = searchParams.get("player");

  const players = index.all_time.players;

  const [sortCol, setSortCol] = useState<SortCol>("launches");
  const [sortAsc, setSortAsc] = useState(false);
  const [filter, setFilter] = useState(playerParam ?? "");

  const toggleSort = (col: SortCol) => {
    if (col === sortCol) setSortAsc(!sortAsc);
    else { setSortCol(col); setSortAsc(false); }
  };
  const arrow = (col: SortCol) => <span style={ARROW_SLOT}>{col === sortCol ? (sortAsc ? "▲" : "▼") : ""}</span>;

  const ranked = useMemo(() => {
    const dir = sortAsc ? 1 : -1;
    const sorted = [...players].sort((a, b) => {
      const diff = ((a[sortCol] ?? 0) - (b[sortCol] ?? 0)) * dir;
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
    let rank = 0;
    let prev = -Infinity;
    return sorted.map((r, i) => {
      const val = r[sortCol] ?? 0;
      if (val !== prev) { rank = i + 1; prev = val; }
      return { ...r, rank };
    });
  }, [players, sortCol, sortAsc]);

  const filtered = useMemo(() => {
    if (!filter) return ranked;
    const q = filter.toLowerCase();
    return ranked.filter(r => r.name.toLowerCase().includes(q));
  }, [ranked, filter]);

  const onPlayerClick = (name: string) => {
    const p = new URLSearchParams(searchParams.toString());
    p.set("player", name);
    router.replace(`/atlantis/?${p.toString()}`, { scroll: false });
    setFilter(name);
  };

  const onPlayerClose = () => {
    const p = new URLSearchParams(searchParams.toString());
    p.delete("player");
    router.replace(`/atlantis/?${p.toString()}`, { scroll: false });
    setFilter("");
  };

  return (
    <div style={section}>
      <div className="display" style={{ fontSize: 13, marginBottom: 12 }}>Players</div>
      {players.length === 0 ? (
        <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{STALE_DATA_NOTICE}</div>
      ) : (
        <PlayersTable
          filtered={filtered} filter={filter} onFilterChange={setFilter}
          sortCol={sortCol} sortAsc={sortAsc} toggleSort={toggleSort} arrow={arrow}
          onPlayerClick={onPlayerClick}
        />
      )}
      {playerParam && players.length > 0 ? <PlayerDetail name={playerParam} player={players.find(p => p.name === playerParam)} onClose={onPlayerClose} /> : null}
    </div>
  );
}

const PLAYERS_PAGE = 200;

function PlayersTable({ filtered, filter, onFilterChange, sortCol, sortAsc, toggleSort, arrow, onPlayerClick }: {
  filtered: (AllTimePlayer & { rank: number })[];
  filter: string;
  onFilterChange: (v: string) => void;
  sortCol: SortCol;
  sortAsc: boolean;
  toggleSort: (col: SortCol) => void;
  arrow: (col: SortCol) => React.ReactNode;
  onPlayerClick: (name: string) => void;
}) {
  const sortProps = { sortCol, sortAsc, toggleSort, arrow };
  const [limit, setLimit] = useState(PLAYERS_PAGE);
  const shown = filtered.slice(0, limit);
  return (
    <>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 8, flexWrap: "wrap" }}>
        <span style={{ position: "relative", display: "inline-block" }}>
          <input type="text" value={filter} onChange={e => onFilterChange(e.target.value)}
            placeholder="Filter by name..."
            style={{ background: "var(--ink-raised)", borderWidth: 1, borderStyle: "solid", borderColor: "var(--hairline-bright)", borderRadius: 3, padding: "4px 24px 4px 8px", color: "var(--text)", fontSize: 12, width: 180 }}
          />
          {filter ? (
            <button type="button" onClick={() => onFilterChange("")}
              style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "var(--text-dim)", cursor: "pointer", fontSize: 12, padding: 0 }}
            >×</button>
          ) : null}
        </span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 12, width: "100%" }}>
          <thead>
            <tr>
              <th className="eyebrow tabular" style={{ ...thStyle, textAlign: "right", cursor: "default", width: 40 }}>#</th>
              <th className="eyebrow" style={{ ...thStyle, textAlign: "left", cursor: "default" }}>Player</th>
              <th className="eyebrow" style={{ ...thStyle, textAlign: "left", cursor: "default" }}>Factions</th>
              <SortHeader col="launches" label="Launches" {...sortProps} />
              <SortHeader col="tournaments" label="Tournaments" {...sortProps} />
              <SortHeader col="top_three" label="Top 3" title="Top-three finishes, including some whose order is not known" {...sortProps} />
              <SortHeader col="first_place" label="1st" {...sortProps} />
              <SortHeader col="second_place" label="2nd" {...sortProps} />
              <SortHeader col="third_place" label="3rd" {...sortProps} />
              <th className="eyebrow tabular" style={{ ...thStyle, textAlign: "right", cursor: "default" }}>First</th>
              <th className="eyebrow tabular" style={{ ...thStyle, textAlign: "right", cursor: "default" }}>Last</th>
              <SortHeader col="qredits" label="Qredits" {...sortProps} />
            </tr>
          </thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.name}>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right", color: "var(--text-dim)" }}>{r.rank}</td>
                <td style={cellStyle}>
                  <button type="button" onClick={() => onPlayerClick(r.name)} style={{ padding: 0, color: "var(--text)", cursor: "pointer" }}>{r.name}</button>
                </td>
                <td style={cellStyle}><FactionsCell factions={r.factions} unattributed={r.unattributed ?? 0} /></td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.launches.toLocaleString("en-US")}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.tournaments}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.top_three || "—"}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.first_place || "—"}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.second_place || "—"}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>{r.third_place || "—"}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right", color: "var(--text-dim)" }}>{r.first_month}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right", color: "var(--text-dim)" }}>{r.last_month}</td>
                <td className="tabular" style={{ ...cellStyle, textAlign: "right" }}>
                  {r.qredits != null && r.qredits > 0 ? compactNumber(r.qredits) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length < filtered.length ? (
        <div style={{ marginTop: 12, color: "var(--text-dim)", fontSize: 12 }}>
          Showing {shown.length.toLocaleString("en-US")} of {filtered.length.toLocaleString("en-US")} players.{" "}
          <button type="button" onClick={() => setLimit(limit + PLAYERS_PAGE)} style={{ padding: 0, color: "var(--text)", cursor: "pointer", textDecoration: "underline" }}>
            Show {PLAYERS_PAGE} more
          </button>
        </div>
      ) : null}
    </>
  );
}

function SortHeader({ col, label, title, sortCol, sortAsc, toggleSort, arrow }: {
  col: SortCol;
  label: string;
  title?: string;
  sortCol: SortCol;
  sortAsc: boolean;
  toggleSort: (col: SortCol) => void;
  arrow: (col: SortCol) => React.ReactNode;
}) {
  return (
    <th className="eyebrow tabular" style={{ ...thStyle, textAlign: "right" }} title={title}
      aria-sort={sortCol === col ? (sortAsc ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => toggleSort(col)} style={{ padding: 0 }}>{label}{arrow(col)}</button>
    </th>
  );
}
