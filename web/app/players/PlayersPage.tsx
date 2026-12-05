"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SiteNav } from "@/components/SiteNav";
import { BASE } from "@/lib/dataOrigin";
import { fetchLeaderboards, type LeaderboardsPayload } from "../leaderboards/lib";
import PlayerSearch from "./PlayerSearch";
import { Atlantis, Battles, Headline, Leaderboards, Overview, type Selected } from "./Sections";
import { fetchIndex, fetchPlayer, type IndexEntry, type Player } from "./lib";

// Player identity, so none of the faction colors or the Mercenary gold: two players can share
// a faction and still need telling apart, and a name already wears its faction's color.
const COLORS: { color: string; rgb: [number, number, number] }[] = [
  { color: "#4ea8ff", rgb: [78, 168, 255] },
  { color: "#ff8c42", rgb: [255, 140, 66] },
];
const PARAMS = ["player", "vs"] as const;

/** The selected player's detail, or null while it loads or when nothing is selected. */
function usePlayer(index: IndexEntry[] | null, name: string | null): { player: Player | null; error: string | null } {
  const [state, setState] = useState<{ key: string; player: Player | null; error: string | null } | null>(null);
  const entry = useMemo(() => (index && name ? index.find((e) => e.key === name.toLowerCase()) ?? null : null), [index, name]);
  useEffect(() => {
    if (!entry) return;
    let live = true;
    fetchPlayer(BASE, entry).then(
      (player) => { if (live) setState({ key: entry.key, player, error: player ? null : `No record for ${entry.name}` }); },
      (err: unknown) => { if (live) setState({ key: entry.key, player: null, error: err instanceof Error ? err.message : String(err) }); },
    );
    return () => { live = false; };
  }, [entry]);
  if (index && name && !entry) return { player: null, error: `No player named ${name}` };
  return state && entry && state.key === entry.key ? state : { player: null, error: null };
}

export default function PlayersPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [index, setIndex] = useState<IndexEntry[] | null>(null);
  const [boards, setBoards] = useState<LeaderboardsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const fail = (err: unknown) => { if (live) setError(err instanceof Error ? err.message : String(err)); };
    fetchIndex(BASE).then((d) => { if (live) setIndex(d); }, fail);
    fetchLeaderboards(BASE).then((d) => { if (live) setBoards(d); }, fail);
    return () => { live = false; };
  }, []);

  const names = PARAMS.map((p) => searchParams.get(p));
  const a = usePlayer(index, names[0]);
  const b = usePlayer(index, names[1]);

  const select = useCallback((param: (typeof PARAMS)[number], name: string | null) => {
    const p = new URLSearchParams(searchParams.toString());
    if (name) p.set(param, name);
    else p.delete(param);
    router.replace(`/players/?${p.toString()}`, { scroll: false });
  }, [searchParams, router]);

  const selected: Selected[] = [a.player, b.player].flatMap((player, i) => (player ? [{ player, ...COLORS[i] }] : []));
  const problems = [error, a.error, b.error].filter((p): p is string => Boolean(p));
  const waiting = !index || (names.some(Boolean) && !problems.length);

  return (
    <main style={{ height: "100dvh", overflow: "auto", background: "var(--ink)", color: "var(--text)" }}>
      <header style={{ borderBottom: "1px solid var(--hairline)", padding: "12px 16px", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
          <h1 className="display" style={{ margin: 0, fontSize: 18 }}>Players</h1>
          <SiteNav />
        </div>
        {index ? (
          <>
            <PlayerSearch index={index} label="Find a player" value={a.player?.name ?? names[0]} swatch={COLORS[0].color} onSelect={(n) => select("player", n)} />
            <PlayerSearch index={index} label="Compare with" value={b.player?.name ?? names[1]} swatch={COLORS[1].color} onSelect={(n) => select("vs", n)} />
          </>
        ) : null}
      </header>

      {problems.map((p) => <div key={p} style={{ padding: "12px 16px 0", color: "var(--legion)" }}>{p}</div>)}
      {selected.length ? (
        <PlayerSections players={selected} boards={boards} />
      ) : (
        <div style={{ padding: 16, color: "var(--text-dim)" }}>
          {waiting ? "Loading…" : `Type a name to look up any of ${index?.length.toLocaleString("en-US")} players, and a second to compare them.`}
        </div>
      )}
    </main>
  );
}

function PlayerSections({ players, boards }: { players: Selected[]; boards: LeaderboardsPayload | null }) {
  return (
    <>
      <Headline players={players} />
      <Overview players={players} />
      {boards ? <Leaderboards players={players} data={boards} /> : null}
      <Battles players={players} />
      <Atlantis players={players} />
    </>
  );
}
