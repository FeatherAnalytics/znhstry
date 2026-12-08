"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SiteNav } from "@/components/SiteNav";
import { BASE } from "@/lib/dataOrigin";
import BoardTable from "./BoardTable";
import PlayerPanel from "./PlayerPanel";
import { BOARDS, boardDates, fetchLeaderboards, formatDay, standings, type LeaderboardsPayload } from "./lib";

const panel: CSSProperties = { borderBottom: "1px solid var(--hairline)", padding: "12px 16px" };
const btn: CSSProperties = {
  borderWidth: 1,
  borderStyle: "solid",
  borderColor: "var(--hairline-bright)",
  background: "var(--ink-raised)",
  padding: "6px 14px",
  borderRadius: 3,
  cursor: "pointer",
  color: "var(--text)",
};
const activeBtn: CSSProperties = { ...btn, borderColor: "var(--text-dim)", background: "var(--hairline)" };

function WorldTotals({ data, dateIndex }: { data: LeaderboardsPayload; dateIndex: number }) {
  const at = data.world_totals.findIndex((w) => w[0] === data.dates[dateIndex]);
  if (at < 0) return null;
  const [, zones, pct] = data.world_totals[at];
  const prev = data.world_totals[at - 1];
  const change = prev ? ` (${zones - prev[1] >= 0 ? "+" : ""}${(zones - prev[1]).toLocaleString("en-US")} zones, ${(pct - prev[2]).toFixed(1)} pts)` : "";
  return (
    <div style={{ color: "var(--text-dim)", marginBottom: 12 }}>
      {zones.toLocaleString("en-US")} zones, {pct}% uncaptured{change}
    </div>
  );
}

function BoardHeading({ data, board, dateIndex }: { data: LeaderboardsPayload; board: string; dateIndex: number }) {
  const meta = BOARDS.find((b) => b.key === board)!;
  const dates = boardDates(data, board);
  const previous = dates[dates.indexOf(dateIndex) - 1];
  const asOf = `as of ${formatDay(data.dates[dateIndex])}`;
  return (
    <>
      <div style={{ marginBottom: 6 }}>
        <span className="display" style={{ fontSize: 13 }}>{meta.label}</span>
        <span style={{ color: "var(--text-dim)", marginLeft: 8 }}>
          {[meta.subtitle, previous === undefined ? asOf : `${asOf}, changes since ${formatDay(data.dates[previous])}`].filter(Boolean).join(" ")}
        </span>
      </div>
      {board === "world" ? <WorldTotals data={data} dateIndex={dateIndex} /> : null}
    </>
  );
}

function resolveBoard(param: string | null): string {
  return BOARDS.some((b) => b.key === param) ? param! : "world";
}

export default function LeaderboardsPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [data, setData] = useState<LeaderboardsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchLeaderboards(BASE).then(
      (d) => { if (live) setData(d); },
      (err: unknown) => { if (live) setError(err instanceof Error ? err.message : String(err)); },
    );
    return () => { live = false; };
  }, []);

  const setParams = useCallback((updates: Record<string, string | null>) => {
    const p = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) p.set(key, value);
      else p.delete(key);
    }
    router.replace(`/leaderboards/?${p.toString()}`, { scroll: false });
  }, [searchParams, router]);

  const board = resolveBoard(searchParams.get("board"));
  const dates = useMemo(() => (data ? boardDates(data, board) : []), [data, board]);
  const dateParam = data ? data.dates.indexOf(searchParams.get("date") ?? "") : -1;
  const dateIndex = dates.includes(dateParam) ? dateParam : dates[dates.length - 1];
  const rows = useMemo(
    () => (data && dateIndex !== undefined ? standings(data, board, dateIndex) : []),
    [data, board, dateIndex],
  );
  const playerKey = searchParams.get("player")?.toLowerCase() ?? null;

  return (
    <main style={{ height: "100dvh", overflow: "auto", background: "var(--ink)", color: "var(--text)" }}>
      <header style={{ ...panel, display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <h1 className="display" style={{ margin: 0, fontSize: 18 }}>Leaderboards</h1>
          <SiteNav />
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {BOARDS.map((b) => (
            <button key={b.key} type="button" onClick={() => setParams({ board: b.key === "world" ? null : b.key, date: null })} style={board === b.key ? activeBtn : btn}>
              {b.label}
            </button>
          ))}
        </div>
        {data && dates.length > 1 ? (
          <select
            value={data.dates[dateIndex]}
            onChange={(e) => setParams({ date: e.target.value })}
            aria-label="Collection date"
            style={{ ...btn, appearance: "auto" }}
          >
            {[...dates].reverse().map((d) => <option key={d} value={data.dates[d]}>{formatDay(data.dates[d])}</option>)}
          </select>
        ) : null}
      </header>

      {error ? (
        <div style={{ padding: 16, color: "var(--legion)" }}>{error}</div>
      ) : !data ? (
        <div style={{ padding: 16, color: "var(--text-dim)" }}>Loading…</div>
      ) : dateIndex === undefined ? (
        <div style={{ padding: 16, color: "var(--text-dim)" }}>No collections for this board yet.</div>
      ) : (
        <>
          <section style={{ padding: 16 }}>
            <BoardHeading data={data} board={board} dateIndex={dateIndex} />
            <BoardTable rows={rows} onPlayerClick={(name) => setParams({ player: name })} />
          </section>
          {playerKey ? <PlayerPanel data={data} playerKey={playerKey} onClose={() => setParams({ player: null })} /> : null}
        </>
      )}
    </main>
  );
}
