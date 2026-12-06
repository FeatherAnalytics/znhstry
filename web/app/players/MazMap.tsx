"use client";

import { useMemo, useRef, useState, type CSSProperties } from "react";
import DeckGL from "@deck.gl/react";
import { WebMercatorViewport } from "@deck.gl/core";
import { BitmapLayer, ScatterplotLayer } from "@deck.gl/layers";
import { TileLayer } from "@deck.gl/geo-layers";
import { useWidth } from "../atlantis/chartUtils";
import { formatDay } from "../leaderboards/lib";
import type { MazZone } from "./lib";

type Rgb = [number, number, number];

export interface MazSeries {
  name: string;
  color: string;
  rgb: Rgb;
  zones: MazZone[];
}

interface Appearance {
  name: string;
  color: string;
  reports: number;
  first: string;
  last: string;
}

interface Dot {
  position: [number, number];
  zoneId: number;
  zone: string;
  /** 0–1: appearances against the player's busiest zone, on a log scale. */
  intensity: number;
  rgb: Rgb;
  appearances: Appearance[];
}

// Neither player's color nor a faction's: a zone both fought in belongs to neither.
const SHARED = { color: "#e6eaf2", rgb: [230, 234, 242] as Rgb };
const HEIGHT = 420;

const basemap = (() => {
  const key = process.env.NEXT_PUBLIC_CARTO_API_KEY;
  const suffix = key ? `?key=${key}` : "";
  return ["a", "b", "c", "d"].map((s) => `https://${s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png${suffix}`);
})();

function mergeZones(series: MazSeries[]): Dot[] {
  const byZone = new Map<number, Dot>();
  for (const { name, color, rgb, zones } of series) {
    // Per player, so a player with 16 appearances still has bright zones beside one with 1,383.
    const busiest = Math.log1p(Math.max(1, ...zones.map((z) => z[2])));
    for (const [lat, lon, reports, zone, zoneId, first, last] of zones) {
      const dot = byZone.get(zoneId) ?? { position: [lon, lat], zoneId, zone, intensity: 0, rgb, appearances: [] };
      dot.intensity = Math.max(dot.intensity, Math.log1p(reports) / busiest);
      dot.appearances.push({ name, color, reports, first, last });
      if (dot.appearances.length > 1) dot.rgb = SHARED.rgb;
      byZone.set(zoneId, dot);
    }
  }
  // Brightest last, so the zones a player fought in most draw on top.
  return [...byZone.values()].sort((a, b) => a.intensity - b.intensity);
}

const alpha = (d: Dot) => Math.round(60 + d.intensity * 195);

function fitView(dots: Dot[], width: number) {
  const lons = dots.map((d) => d.position[0]);
  const lats = dots.map((d) => d.position[1]);
  const { longitude, latitude, zoom } = new WebMercatorViewport({ width, height: HEIGHT }).fitBounds(
    [[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]],
    { padding: 40, maxZoom: 9 },
  );
  return { longitude, latitude, zoom };
}

const overlay: CSSProperties = {
  position: "absolute",
  top: 8,
  right: 8,
  zIndex: 1,
  minWidth: 220,
  padding: "10px 12px",
  background: "rgba(10,13,19,0.88)",
  border: "1px solid var(--hairline-bright)",
  borderRadius: 3,
  fontSize: 12,
};

function ZoneCard({ dot, onClose }: { dot: Dot; onClose: () => void }) {
  return (
    <div style={overlay}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 6 }}>
        <span className="display" style={{ fontSize: 13 }}>{dot.zone}</span>
        <button type="button" onClick={onClose} aria-label="Close" style={{ color: "var(--text-dim)", cursor: "pointer" }}>✕</button>
      </div>
      <div style={{ color: "var(--text-dim)", marginBottom: 8 }}>Zone {dot.zoneId}</div>
      {dot.appearances.map((a) => (
        <div key={a.name} style={{ marginTop: 6 }}>
          <div style={{ color: a.color }}>{a.name}</div>
          <div className="tabular">{a.reports.toLocaleString("en-US")} {a.reports === 1 ? "appearance" : "appearances"}</div>
          <div className="tabular" style={{ color: "var(--text-dim)" }}>
            {a.first === a.last ? formatDay(a.first) : `${formatDay(a.first)} – ${formatDay(a.last)}`}
          </div>
        </div>
      ))}
    </div>
  );
}

function Legend({ series }: { series: MazSeries[] }) {
  const keys = series.length > 1 ? [...series.map((s) => ({ label: s.name, color: s.color })), { label: "Both", color: SHARED.color }] : [];
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px", marginTop: 6, fontSize: 11, color: "var(--text-dim)", minHeight: 16 }}>
      {keys.map((k) => (
        <span key={k.label} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: k.color }} aria-hidden />
          {k.label}
        </span>
      ))}
      <span>Brighter: more appearances</span>
      <span style={{ marginLeft: "auto" }}>Click a zone for details</span>
    </div>
  );
}

/** Every zone a regular battle report put the players in, brighter where they appear more. */
export default function MazMap({ series }: { series: MazSeries[] }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [picked, setPicked] = useState<{ key: string; zoneId: number } | null>(null);
  const seriesKey = series.map((s) => s.name).join("|");
  const dots = useMemo(() => mergeZones(series), [series]);
  const view = useMemo(() => (dots.length && width ? fitView(dots, width) : null), [dots, width]);
  const selected = picked?.key === seriesKey ? dots.find((d) => d.zoneId === picked.zoneId) : undefined;

  const layers = [
    new TileLayer({
      id: "basemap",
      data: basemap,
      tileSize: 256,
      renderSubLayers: (props) => {
        const { boundingBox } = props.tile;
        return new BitmapLayer(props, {
          data: undefined,
          image: props.data,
          bounds: [boundingBox[0][0], boundingBox[0][1], boundingBox[1][0], boundingBox[1][1]],
        });
      },
    }),
    new ScatterplotLayer<Dot>({
      id: "maz",
      data: dots,
      pickable: true,
      stroked: true,
      radiusUnits: "pixels",
      getPosition: (d) => d.position,
      // One size for every zone: sizing by appearances buried the zones around a busy one.
      getRadius: 5,
      getFillColor: (d) => [...d.rgb, alpha(d)],
      getLineColor: (d) => (d.zoneId === selected?.zoneId ? [255, 255, 255, 255] : [...d.rgb, alpha(d)]),
      getLineWidth: (d) => (d.zoneId === selected?.zoneId ? 3 : 1),
      lineWidthUnits: "pixels",
      updateTriggers: { getLineColor: selected?.zoneId, getLineWidth: selected?.zoneId },
    }),
  ];

  return (
    <div>
      <div ref={box} style={{ position: "relative", height: HEIGHT, border: "1px solid var(--hairline)", borderRadius: 3, overflow: "hidden" }}>
        {view ? (
          <DeckGL
            key={seriesKey}
            initialViewState={view}
            controller
            layers={layers}
            onClick={({ object }) => setPicked(object ? { key: seriesKey, zoneId: (object as Dot).zoneId } : null)}
            getCursor={({ isHovering, isDragging }) => (isDragging ? "grabbing" : isHovering ? "pointer" : "grab")}
          >
            {/* Required by the basemap's license, not decoration. */}
            <a href="https://carto.com/attributions" target="_blank" rel="noreferrer noopener" className="eyebrow"
              style={{ position: "absolute", left: 8, bottom: 6, fontSize: 9, color: "var(--text-dim)", textDecoration: "none", background: "rgba(10,13,19,0.6)", padding: "2px 6px" }}>
              © OpenStreetMap · CARTO
            </a>
          </DeckGL>
        ) : null}
        {selected ? <ZoneCard dot={selected} onClose={() => setPicked(null)} /> : null}
      </div>
      <Legend series={series} />
    </div>
  );
}
