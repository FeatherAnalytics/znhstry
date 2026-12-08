"use client";

import dynamic from "next/dynamic";
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { MultiSeries } from "@/components/charts/MultiSeries";
import { factionColor } from "../atlantis/lib";
import { playerChartItems, sharedScale, type ChartScale, type Podium } from "../atlantis/AllTime";
import { BOARDS, boardDates, formatDay, playerHistory, type LeaderboardsPayload } from "../leaderboards/lib";
import {
  atlantisTotals,
  battleTotals,
  earned,
  formatMonth,
  isMercenary,
  MERCENARY_MEDALS,
  nameColor,
  type BattleTotals,
  type Player,
} from "./lib";

// deck.gl is most of this page's JavaScript and the map sits at the bottom of it.
const MazMap = dynamic(() => import("./MazMap"), { ssr: false });

export interface Selected {
  player: Player;
  /** Identity color for charts and swatches; never a faction color. */
  color: string;
  rgb: [number, number, number];
}

const section: CSSProperties = { padding: "16px 16px 24px", borderTop: "1px solid var(--hairline)" };
const cell: CSSProperties = { padding: "8px 10px", borderBottom: "1px solid var(--hairline)", whiteSpace: "nowrap", verticalAlign: "top" };
const right: CSSProperties = { ...cell, textAlign: "right" };
const dim = (text: string) => <span style={{ color: "var(--text-dim)" }}>{text}</span>;
const num = (n: number | null | undefined) => (n == null ? dim("—") : n.toLocaleString("en-US"));
const day = (iso: string | null) => (iso ? formatDay(iso) : dim("—"));
const month = (m: string | undefined) => (m ? formatMonth(m) : dim("—"));

/** A column per player wherever each fits at 360 px, otherwise stacked, so a phone never scrolls sideways. */
const playerColumns = (n: number) => (n > 1 ? "repeat(auto-fit, minmax(min(360px, 100%), 1fr))" : "1fr");

function Section({ title, children, style }: { title: ReactNode; children: ReactNode; style?: CSSProperties }) {
  return (
    <section style={{ ...section, ...style }}>
      <h2 className="display" style={{ fontSize: 14, margin: "0 0 12px" }}>{title}</h2>
      {children}
    </section>
  );
}

function Swatch({ color }: { color: string }) {
  return <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, background: color, marginRight: 6 }} aria-hidden />;
}

function PlayerName({ s }: { s: Selected }) {
  return <span style={{ color: nameColor(s.player) }}><Swatch color={s.color} />{s.player.name}</span>;
}

/** One row per measure, one column per selected player. */
function StatTable({ players, rows }: { players: Selected[]; rows: [string, (p: Player) => ReactNode][] }) {
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", fontSize: 12 }}>
        <thead>
          <tr>
            <th style={cell} />
            {players.map((s) => <th key={s.player.name} className="eyebrow" style={right}><PlayerName s={s} /></th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <td style={{ ...cell, color: "var(--text-dim)" }}>{label}</td>
              {players.map(({ player }) => <td key={player.name} className="tabular" style={right}>{value(player)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MercenaryBadge() {
  return (
    <span
      title={`Earned all three defection medals: ${MERCENARY_MEDALS.join(", ")}`}
      style={{ border: "1px solid var(--gold)", color: "var(--gold)", borderRadius: 3, padding: "1px 6px", fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", whiteSpace: "nowrap" }}
    >
      Mercenary
    </span>
  );
}

export function Headline({ players }: { players: Selected[] }) {
  return (
    <div style={{ display: "flex", gap: 32, flexWrap: "wrap", padding: 16 }}>
      {players.map((s) => {
        const [level, faction, status, rank] = s.player.profile;
        return (
          <div key={s.player.name} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span className="display" style={{ fontSize: 18 }}><PlayerName s={s} /></span>
              {faction ? <span style={{ color: factionColor(faction) }}>{faction}</span> : null}
              {isMercenary(s.player) ? <MercenaryBadge /> : null}
            </div>
            <div style={{ color: "var(--text-dim)" }}>
              {level === null ? "No profile found on the portal" : [`Level ${level}`, status, rank].filter(Boolean).join(" · ")}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Profile({ players }: { players: Selected[] }) {
  return (
    <Section title="Profile" style={{ flex: "0 1 auto", minWidth: 0 }}>
      <StatTable
        players={players}
        rows={[
          ["Started", (p) => day(p.profile[6])],
          ["Rank since", (p) => day(p.profile[5])],
          ["Rank points", (p) => num(p.profile[4])],
          ["Profile read", (p) => day(p.profile[7])],
        ]}
      />
    </Section>
  );
}

function Medal({ name, state }: { name: string; state: boolean | null }) {
  const style: CSSProperties = state
    ? { borderColor: "var(--hairline-bright)", color: "var(--text)" }
    : { borderColor: "var(--hairline)", color: "var(--text-dim)", opacity: state === null ? 0.5 : 0.6, textDecoration: state === null ? "none" : "line-through" };
  return (
    <span title={state === null ? "Not collected yet" : state ? "Earned" : "Not earned"} style={{ border: "1px solid", borderRadius: 3, padding: "2px 6px", fontSize: 11, ...style }}>
      {name}
    </span>
  );
}

function PlayerBadges({ s }: { s: Selected }) {
  const { player } = s;
  if (!player.medals) return <div>{dim("No profile found on the portal.")}</div>;
  const count = player.medalNames.filter((m) => earned(player, m)).length;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
        <PlayerName s={s} />
        {dim(`${count} of ${player.medalNames.length}`)}
        {isMercenary(player) ? <MercenaryBadge /> : null}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {player.medalNames.map((m) => <Medal key={m} name={m} state={earned(player, m)} />)}
      </div>
    </div>
  );
}

function Badges({ players }: { players: Selected[] }) {
  return (
    <Section title="Badges" style={{ flex: "1 1 480px", minWidth: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: playerColumns(players.length), gap: 24 }}>
        {players.map((s) => <PlayerBadges key={s.player.name} s={s} />)}
      </div>
    </Section>
  );
}

/** Profile beside Badges on a wide screen, stacked on a narrow one. */
export function Overview({ players }: { players: Selected[] }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "stretch" }}>
      <Profile players={players} />
      <Badges players={players} />
    </div>
  );
}

export function Leaderboards({ players, data }: { players: Selected[]; data: LeaderboardsPayload }) {
  const histories = players.map(({ player }) => new Map(playerHistory(data, player.name.toLowerCase()).map((h) => [h.board, h])));
  const boards = BOARDS.filter((b) => histories.some((h) => h.has(b.key)));
  if (boards.length === 0) return <Section title="Leaderboards">{dim("Not listed on any of the seven leaderboards.")}</Section>;
  return (
    <Section title="Leaderboards">
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr>
              <th style={cell} />
              {players.map((s) => <th key={s.player.name} colSpan={2} className="eyebrow" style={right}><PlayerName s={s} /></th>)}
            </tr>
            <tr>
              <th className="eyebrow" style={{ ...cell, textAlign: "left" }}>Board</th>
              {players.map((s) => (
                <Fragment key={s.player.name}>
                  <th className="eyebrow" style={right}>Rank</th>
                  <th className="eyebrow" style={right}>Value</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {boards.map((b) => (
              <tr key={b.key}>
                <td style={{ ...cell, color: "var(--text-dim)" }}>
                  {b.subtitle ? `${b.label} (${b.subtitle.toLowerCase()})` : b.label}, {formatDay(histories.find((h) => h.has(b.key))!.get(b.key)!.asOf)}
                </td>
                {histories.map((h, i) => {
                  const s = h.get(b.key)?.latest;
                  return (
                    <Fragment key={players[i].player.name}>
                      <td className="tabular" style={right}>{s ? `#${s.rank}` : dim("not listed")}</td>
                      <td className="tabular" style={right}>{s ? s.value.toLocaleString("en-US") : dim("—")}</td>
                    </Fragment>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))", gap: "12px 24px", marginTop: 16 }}>
        {boards.map((b) => {
          const dates = boardDates(data, b.key);
          return (
            <MultiSeries
              key={b.key}
              x={dates.map((d) => Date.parse(`${data.dates[d]}T00:00:00Z`) / 1000)}
              series={players.map(({ player, color }, i) => ({ label: player.name, color, values: histories[i].get(b.key)?.values ?? dates.map(() => null) }))}
              title={b.label}
              subtitle={b.subtitle}
              labelOf={(t) => formatDay(new Date(t * 1000).toISOString().slice(0, 10))}
              height={150}
            />
          );
        })}
      </div>
    </Section>
  );
}

const mazTitle = (
  <a href="https://portal.qonqr.com/Home/MostActiveZones" target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }}>
    Most Active Zones
  </a>
);

const ratio = (t: BattleTotals | null) => (t && t.lost ? (t.kills / t.lost).toFixed(2) : dim("—"));

export function Battles({ players }: { players: Selected[] }) {
  const totals = new Map(players.map(({ player }) => [player, battleTotals(player)]));
  if (![...totals.values()].some(Boolean)) {
    return <Section title={mazTitle}>{dim("No Most Active Zones appearances outside Atlantis.")}</Section>;
  }
  const t = (p: Player) => totals.get(p) ?? null;
  return (
    <Section title={mazTitle}>
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap", alignItems: "flex-start" }}>
        <StatTable
          players={players}
          rows={[
            ["Appearances", (p) => num(t(p)?.reports)],
            ["Zones", (p) => num(p.maz?.length)],
            ["Launches", (p) => num(t(p)?.launches)],
            ["Bots killed", (p) => num(t(p)?.kills)],
            ["Bots lost", (p) => num(t(p)?.lost)],
            ["Killed per lost", (p) => ratio(t(p))],
            ["First", (p) => month(t(p)?.first)],
            ["Latest", (p) => month(t(p)?.last)],
          ]}
        />
        <div style={{ flex: "1 1 480px", minWidth: 0 }}>
          <MazMap series={players.map(({ player, color, rgb }) => ({ name: player.name, color, rgb, zones: player.maz ?? [] }))} />
        </div>
      </div>
    </Section>
  );
}

function Factions({ factions }: { factions: string[] }) {
  if (!factions.length) return dim("—");
  // The table cells never wrap; three factions can, between names, so the table fits a phone.
  return (
    <span style={{ whiteSpace: "normal" }}>
      {factions.map((f, i) => <Fragment key={f}>{i ? ", " : ""}<span style={{ color: factionColor(f), whiteSpace: "nowrap" }}>{f}</span></Fragment>)}
    </span>
  );
}

export function Atlantis({ players }: { players: Selected[] }) {
  const totals = new Map(players.map(({ player }) => [player, atlantisTotals(player)]));
  if (![...totals.values()].some(Boolean)) {
    return <Section title="Atlantis">{dim("No Atlantis tournament on record.")}</Section>;
  }
  const t = (p: Player) => totals.get(p) ?? null;
  const withRows = players.filter((s) => s.player.atlantis?.length);
  const scale = withRows.length > 1
    ? sharedScale(withRows.map((s) => ({ rows: s.player.atlantis!, podium: podiumOf(s.player) })))
    : undefined;
  return (
    <Section title="Atlantis">
      <StatTable
        players={players}
        rows={[
          ["Tournaments", (p) => num(t(p)?.tournaments)],
          ["Launches", (p) => num(t(p)?.launches)],
          ["Qredits won", (p) => num(t(p)?.qredits == null ? null : Math.round(t(p)!.qredits!))],
          ["Factions", (p) => <Factions factions={t(p)?.factions ?? []} />],
          ["Top-three finishes", (p) => num(p.podium?.[0] ?? (t(p) ? 0 : null))],
          ["1st / 2nd / 3rd", (p) => (p.podium ? `${p.podium[1]} / ${p.podium[2]} / ${p.podium[3]}` : dim("—"))],
          ["First", (p) => month(t(p)?.first)],
          ["Latest", (p) => month(t(p)?.last)],
        ]}
      />
      <AtlantisChartRows players={players} scale={scale} />
    </Section>
  );
}

function podiumOf(player: Player): Podium {
  const [top_three, first_place, second_place, third_place] = player.podium ?? [0, 0, 0, 0];
  return { top_three, first_place, second_place, third_place };
}

/**
 * One row per chart, each holding that chart for every player: side by side where they fit, one
 * above the other on a phone, so a pair being compared is never split by the rest of the charts.
 */
function AtlantisChartRows({ players, scale }: { players: Selected[]; scale?: ChartScale }) {
  const items = players.map(({ player }) => (player.atlantis?.length ? playerChartItems(player.atlantis, podiumOf(player), scale) : null));
  const keys = items.find(Boolean)?.map((item) => item.key) ?? [];
  return (
    <>
      {keys.map((key, k) => (
        <div key={key} style={{ display: "grid", gridTemplateColumns: playerColumns(players.length), gap: "12px 24px", marginTop: 20 }}>
          {players.map((s, i) => (
            <div key={s.player.name} style={{ minWidth: 0 }}>
              {players.length > 1 ? <div style={{ fontSize: 11, marginBottom: 4 }}><PlayerName s={s} /></div> : null}
              {items[i]?.[k].node ?? dim("No Atlantis tournament on record.")}
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
