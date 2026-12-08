"use client";

import { useMemo, type CSSProperties, type ReactNode } from "react";
import { MultiSeries, type Series } from "@/components/charts/MultiSeries";
import {
  parseObsTimestamps,
  formatObs,
  formatDateTime,
  factionColor,
  factionHex,
  cumulativeGains,
  factionBotTotals,
  rollingHourRates,
  rollingHourActivePlayers,
  hourlyActivePlayers,
  utcHours,
  FACTION_ORDER,
  type MonthPayload,
  type TournamentSummary,
} from "./lib";
import Leaderboard from "./Leaderboard";
import ZoneTables from "./ZoneTables";
import { compactNumber } from "@/lib/number";

export type TournamentView = "factions" | "players" | "zones";

interface Props {
  month: MonthPayload;
  tournament: TournamentSummary;
  view: TournamentView;
  subNav: ReactNode;
  onPlayerClick: (faction: string, name: string) => void;
  onZoneClick: (key: string) => void;
}

const section: CSSProperties = { padding: "16px 16px 24px" };

function Placements({ month, tournament }: { month: MonthPayload; tournament: TournamentSummary }) {
  const label = tournament.is_finished ? "Final" : "If standings held";
  return (
    <div style={section}>
      <div className="eyebrow" style={{ marginBottom: 10 }}>{label}</div>
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
        {month.placements.map(([faction, zones], i) => (
          <div key={faction} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 20, fontWeight: 700, color: "var(--text-dim)" }}>{i + 1}</span>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: factionColor(faction) }} />
            <span style={{ fontWeight: 600 }}>{faction}</span>
            <span className="tabular" style={{ color: "var(--text-dim)" }}>
              {zones} zones · {compactNumber(factionBotTotals(month, faction).at(-1) ?? 0)} bots
            </span>
          </div>
        ))}
      </div>
      <div style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 8 }}>
        {tournament.observations} observations, {formatDateTime(tournament.first_observed_at)} to{" "}
        {formatDateTime(tournament.last_observed_at)}
      </div>
    </div>
  );
}

function hasPositiveGain(month: MonthPayload): boolean {
  for (const f of FACTION_ORDER) {
    const fd = month.factions[f];
    if (!fd) continue;
    for (let i = 0; i < fd.launches_gained.length; i++) {
      if ((fd.launches_gained[i] ?? 0) > 0) return true;
    }
  }
  return false;
}

function FactionBars({ month, tournament }: { month: MonthPayload; tournament: TournamentSummary }) {
  const length = tournament.stacking_days + tournament.battle_days;
  const hours = length * 24;
  const pairs = FACTION_ORDER.filter(f => month.players[f]).map(f => {
    let sum = 0;
    for (const p of Object.values(month.players[f] ?? {})) {
      const arr = p.launches;
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i] != null) { sum += arr[i]!; break; }
      }
    }
    return { f, total: sum };
  }).sort((a, b) => b.total - a.total);
  const factions = pairs.map(p => p.f);
  const totals = pairs.map(p => p.total);
  const max = Math.max(...totals, 1);

  return (
    <div style={section}>
      <div className="eyebrow" style={{ marginBottom: 8 }}>Faction launches</div>
      <div style={{ color: "var(--text-dim)", fontSize: 10, marginBottom: 12 }}>
        Final-board launches over {length} days
      </div>
      {factions.map((f, i) => {
        const rate = hours > 0 ? totals[i] / hours : 0;
        return (
          <div key={f} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <span style={{ width: 60, fontSize: 11, color: factionColor(f), fontWeight: 600 }}>{f}</span>
            <div style={{ flex: 1, height: 14, background: "var(--hairline)", borderRadius: 2, overflow: "hidden" }}>
              <div style={{ width: `${(totals[i] / max) * 100}%`, height: "100%", background: factionHex(f), borderRadius: 2 }} />
            </div>
            <span className="tabular" style={{ fontSize: 11, width: 90, textAlign: "right" }}>
              {compactNumber(totals[i])}
            </span>
            <span className="tabular" style={{ fontSize: 10, color: "var(--text-dim)", width: 90, textAlign: "right" }}>
              est. {compactNumber(rate)}/hr
            </span>
          </div>
        );
      })}
    </div>
  );
}

function FactionCharts({ month, tournament }: { month: MonthPayload; tournament: TournamentSummary }) {
  if (!hasPositiveGain(month)) {
    return <FactionBars month={month} tournament={tournament} />;
  }

  const obsTs = parseObsTimestamps(month.observations);

  const launchesSeries: Series[] =
    FACTION_ORDER.filter((f) => month.factions[f]).map((f) => ({
      label: f,
      color: factionHex(f),
      values: month.factions[f].launches_total.map((v) => v ?? null),
    }));

  const rateSeries: Series[] =
    FACTION_ORDER.filter((f) => month.factions[f]).map((f) => ({
      label: f,
      color: factionHex(f),
      values: rollingHourRates(
        cumulativeGains(month.factions[f].launches_gained, month.factions[f].launches_total),
        obsTs,
      ),
    }));

  const botSeries: Series[] =
    FACTION_ORDER.filter((f) => month.factions[f]).map((f) => ({
      label: f,
      color: factionHex(f),
      values: factionBotTotals(month, f),
    }));

  const botDeltaSeries: Series[] = botSeries.map((s) => ({
    ...s,
    values: rollingHourRates(s.values, obsTs),
  }));

  const hours = utcHours(obsTs);
  const activeHourlySeries: Series[] =
    FACTION_ORDER.filter((f) => month.factions[f]).map((f) => ({
      label: f,
      color: factionHex(f),
      values: hourlyActivePlayers(month.players[f] ?? {}, obsTs, hours),
    }));

  const activeShareSeries: Series[] =
    FACTION_ORDER.filter((f) => month.factions[f]).map((f) => {
      const onBoard = month.factions[f].players_on_board;
      return {
        label: f,
        color: factionHex(f),
        values: rollingHourActivePlayers(month.players[f] ?? {}, obsTs).map((active, i) =>
          active !== null && onBoard[i] ? (active / onBoard[i]!) * 100 : null,
        ),
      };
    });

  return (
    <div className="chart-pairs" style={section}>
      <MultiSeries x={obsTs} series={launchesSeries} title="Faction launches" subtitle="running total" labelOf={formatObs} />
      <MultiSeries
        x={obsTs}
        series={rateSeries}
        title="Launches, rolling 60 minutes"
        subtitle="gained over the 60 minutes to each read"
        labelOf={formatObs}
        unit="/60 min"
      />
      <MultiSeries x={obsTs} series={botSeries} title="Bot counts" subtitle="across all zones" labelOf={formatObs} />
      <MultiSeries
        x={obsTs}
        series={botDeltaSeries}
        title="Bot count delta, rolling 60 minutes"
        subtitle="change over the 60 minutes to each read"
        labelOf={formatObs}
        unit="/60 min"
        signed
      />
      <MultiSeries
        x={hours}
        series={activeHourlySeries}
        title="Players launching, by hour"
        subtitle="players whose launch count rose in each UTC hour, each counted once"
        labelOf={formatObs}
      />
      <MultiSeries
        x={obsTs}
        series={activeShareSeries}
        title="Share of the board launching, rolling 60 minutes"
        subtitle="percent of each faction's board whose launch count rose in the 60 minutes to each read"
        labelOf={formatObs}
        unit="%"
      />
    </div>
  );
}

export default function Dashboard({ month, tournament, view, subNav, onPlayerClick, onZoneClick }: Props) {
  const obsTs = useMemo(() => parseObsTimestamps(month.observations), [month.observations]);

  return (
    <>
      <Placements month={month} tournament={tournament} />
      {subNav}
      {view === "factions" ? (
        <FactionCharts month={month} tournament={tournament} />
      ) : view === "zones" ? (
        <div style={section}>
          <ZoneTables month={month} obsTimestamps={obsTs} onZoneClick={onZoneClick} />
        </div>
      ) : (
        <div style={section}>
          <Leaderboard month={month} obsTimestamps={obsTs} onPlayerClick={onPlayerClick} />
        </div>
      )}
    </>
  );
}
