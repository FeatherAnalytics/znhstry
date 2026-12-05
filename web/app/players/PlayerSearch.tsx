"use client";

import { useId, useMemo, useState, type CSSProperties } from "react";
import { factionColor } from "../atlantis/lib";
import { suggest, type IndexEntry } from "./lib";

const input: CSSProperties = {
  width: 220,
  padding: "6px 10px",
  border: "1px solid var(--hairline-bright)",
  borderRadius: 3,
  background: "var(--ink-raised)",
  color: "var(--text)",
  font: "inherit",
};
const list: CSSProperties = {
  position: "absolute",
  top: "100%",
  left: 0,
  zIndex: 10,
  width: 260,
  margin: "2px 0 0",
  padding: 0,
  listStyle: "none",
  background: "var(--ink-raised)",
  border: "1px solid var(--hairline-bright)",
  borderRadius: 3,
};

interface Props {
  index: IndexEntry[];
  label: string;
  /** The selected player's name, shown when the box is not being typed in. */
  value: string | null;
  swatch: string;
  onSelect: (name: string | null) => void;
}

export default function PlayerSearch({ index, label, value, swatch, onSelect }: Props) {
  const id = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const typing = query !== null;
  const options = useMemo(() => (typing ? suggest(index, query) : []), [index, query, typing]);

  const choose = (entry: IndexEntry | undefined) => {
    if (!entry) return;
    setQuery(null);
    onSelect(entry.name);
  };

  return (
    <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 6 }}>
      <span style={{ width: 10, height: 10, borderRadius: 2, background: swatch }} aria-hidden />
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={options.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={options.length ? `${id}-${active}` : undefined}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        value={query ?? value ?? ""}
        style={input}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onBlur={() => setQuery(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, options.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            choose(options[active]);
          } else if (e.key === "Escape") {
            setQuery(null);
          }
        }}
      />
      {value ? (
        <button type="button" onClick={() => onSelect(null)} aria-label={`Clear ${label}`} style={{ color: "var(--text-dim)", cursor: "pointer" }}>
          ✕
        </button>
      ) : null}
      {options.length ? (
        <ul id={`${id}-list`} role="listbox" style={list}>
          {options.map((entry, i) => (
            <li
              key={entry.key}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: click lands after the input's blur has closed the list.
              onMouseDown={(e) => {
                e.preventDefault();
                choose(entry);
              }}
              onMouseEnter={() => setActive(i)}
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 8,
                padding: "6px 10px",
                cursor: "pointer",
                background: i === active ? "var(--hairline)" : "transparent",
              }}
            >
              <span>{entry.name}</span>
              {entry.faction ? <span style={{ color: factionColor(entry.faction) }}>{entry.faction}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
