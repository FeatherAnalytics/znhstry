"use client";

import { SiteNav } from "@/components/SiteNav";
import TemplateForm from "./TemplateForm";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { DATA_ROOT } from "@/lib/dataOrigin";
import { openDuckDB, type MartsMeta, type ResultTable, type Warehouse } from "@/lib/duckdbWasm";

const DISPLAY_CAP = 1_000;
const CSV_CAP = 100_000;

const STARTER_SQL = `-- Bots on the ground per faction, by country, on the newest day in the record
select country_name, legion_bots, swarm_bots, faceless_bots, total_bots
from dim_country
order by total_bots desc
limit 25`;

const count = (n: number): string => n.toLocaleString("en-US");
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// Arrow's DataType.toString(): "Timestamp<MICROSECOND>", "Date32<DAY>", "Int64",
// "Uint8", "Float64", "Decimal[...]". Dates and timestamps both arrive as
// epoch-millisecond numbers, and a decimal arrives as its unscaled integer, so
// only the declared type tells them from a count.
type Kind = "timestamp" | "date" | "number" | "decimal" | "other";
const kindOf = (type: string): Kind => {
  if (type.startsWith("Timestamp")) return "timestamp";
  if (type.startsWith("Date")) return "date";
  if (type.startsWith("Decimal")) return "decimal";
  if (/^(U?Int|Float)/.test(type)) return "number";
  return "other";
};
const numeric = (kind: Kind): boolean => kind === "number" || kind === "decimal";

interface Column {
  name: string;
  kind: Kind;
  scale: number;
  get: (row: number) => unknown;
}

const columnsOf = (table: ResultTable): Column[] =>
  table.schema.fields.map((field, i) => {
    const vector = table.getChildAt(i);
    return {
      name: field.name,
      kind: kindOf(String(field.type)),
      scale: (field.type as { scale?: number }).scale ?? 0,
      get: (row: number) => vector?.get(row) as unknown,
    };
  });

const bigintSafe = (_key: string, value: unknown): unknown =>
  typeof value === "bigint" ? String(value) : value;

/** "-15" at scale 1 is "-1.5"; the digits are padded so scale 3 gives "0.015". */
const placeDecimalPoint = (unscaled: string, scale: number): string => {
  if (scale <= 0) return unscaled;
  const negative = unscaled.startsWith("-");
  const digits = (negative ? unscaled.slice(1) : unscaled).padStart(scale + 1, "0");
  const point = digits.length - scale;
  return `${negative ? "-" : ""}${digits.slice(0, point)}.${digits.slice(point)}`;
};

/** null stays null so the grid and the CSV can each render it their own way. */
const formatCell = (value: unknown, column: Column): string | null => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const { kind } = column;
  if (kind === "timestamp" && typeof value === "number") return new Date(value).toISOString();
  if (kind === "date" && typeof value === "number") return new Date(value).toISOString().slice(0, 10);
  if (kind === "decimal") return placeDecimalPoint(String(value), column.scale);
  if (typeof value === "object") return JSON.stringify(value, bigintSafe);
  return String(value);
};

/** RFC 4180: quote when the field holds a comma, a quote, or a line break. */
const csvField = (text: string | null): string => {
  if (text === null) return "";
  const quote = String.fromCharCode(34);
  const risky = text.includes(",") || text.includes(quote) || text.includes("\n") || text.includes("\r");
  return risky ? `${quote}${text.replaceAll(quote, quote + quote)}${quote}` : text;
};

const buildCsv = (table: ResultTable): string => {
  const columns = columnsOf(table);
  const rows = Math.min(table.numRows, CSV_CAP);
  const lines = [columns.map((c) => csvField(c.name)).join(",")];
  for (let r = 0; r < rows; r++) {
    lines.push(columns.map((c) => csvField(formatCell(c.get(r), c))).join(","));
  }
  return lines.join("\n") + "\n";
};

const downloadCsv = (table: ResultTable): void => {
  const url = URL.createObjectURL(new Blob([buildCsv(table)], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "query.csv";
  anchor.click();
  URL.revokeObjectURL(url);
};

interface QueryResult {
  table: ResultTable;
  elapsedMs: number;
}

function useWarehouse(): { warehouse: Warehouse | null; bootError: string | null } {
  const [warehouse, setWarehouse] = useState<Warehouse | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    openDuckDB().then(
      (w) => live && setWarehouse(w),
      (error: unknown) => live && setBootError(errorText(error)),
    );
    return () => {
      live = false;
    };
  }, []);
  return { warehouse, bootError };
}

const MIN_VISIBLE_MS = 250;

function useQuery(warehouse: Warehouse | null) {
  const [running, setRunning] = useState(false);
  const [queued, setQueued] = useState(false);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);
  const pending = useRef<string | null>(null);

  const executeRef = useRef<((sql: string) => Promise<void>) | null>(null);
  executeRef.current = async (sql: string) => {
    if (warehouse === null) return;
    inflight.current = true;
    setRunning(true);
    setQueued(false);
    const started = performance.now();
    try {
      await warehouse.bind(sql);
      const table = await warehouse.conn.query(sql);
      const elapsed = performance.now() - started;
      const remaining = MIN_VISIBLE_MS - elapsed;
      if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
      if (pending.current !== null) return;
      setResult({ table, elapsedMs: elapsed });
      setError(null);
    } catch (failure: unknown) {
      if (pending.current !== null) return;
      setResult(null);
      setError(errorText(failure));
    } finally {
      inflight.current = false;
      const next = pending.current;
      pending.current = null;
      if (next !== null) {
        void executeRef.current?.(next);
      } else {
        setRunning(false);
      }
    }
  };

  const run = useCallback(
    (sql: string) => {
      if (warehouse === null) return;
      if (inflight.current) {
        pending.current = sql;
        setQueued(true);
        return;
      }
      void executeRef.current?.(sql);
    },
    [warehouse],
  );

  return { run, running, queued, result, error };
}

const panel: CSSProperties = { borderBottom: "1px solid var(--hairline)", padding: "12px 16px" };
const buttonStyle: CSSProperties = {
  border: "1px solid var(--hairline-bright)",
  background: "var(--ink-raised)",
  padding: "6px 14px",
  borderRadius: 3,
  whiteSpace: "nowrap",
};

function Header({ meta, loading }: { meta: MartsMeta | null; loading: boolean }) {
  const line = meta
    ? `Zone History · data through ${meta.newest_event_date} · ${Object.keys(meta.tables).length} tables`
    : loading
      ? "Zone History · Loading DuckDB…"
      : "Zone History";
  return (
    <header style={{ ...panel, display: "flex", alignItems: "center", gap: 16 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        <h1 className="display" style={{ margin: 0, fontSize: 18 }}>
          Query
        </h1>
        <SiteNav />
      </div>
      <span style={{ color: "var(--text-dim)" }}>{line}</span>
    </header>
  );
}

/**
 * Four groups by what the tables are about, not by `fct_`/`dim_`/`stg_` prefix -- the
 * modeling layer is a fact about how the warehouse is built, and a player reading this
 * list wants to know which tables answer which question. Anything not named here falls
 * into Reference, so a new mart appears in the list rather than vanishing from it.
 */
const GROUPS: { label: string; has: (name: string) => boolean }[] = [
  {
    label: "Zones & geography",
    // Excludes battle explicitly rather than relying on the order of this list:
    // `fct_zone_battles` matches on "zone" too, and it belongs with the battle
    // record rather than with the geography.
    has: (n) =>
      !n.includes("atlantis") &&
      !n.includes("battle") &&
      (n.includes("zone") || n === "fct_country_daily" || n === "fct_global_daily"),
  },
  { label: "Most Active Zones", has: (n) => !n.includes("atlantis") && n.includes("battle") },
  { label: "Atlantis tournament", has: (n) => n.includes("atlantis") },
  { label: "Players", has: (n) => !n.includes("atlantis") && (n.includes("player") || n.includes("leaderboard")) },
];

/** Staging, then dimensions, then facts. Anything unprefixed sorts last. */
const KINDS = ["stg_", "dim_", "fct_"];
const kindRank = (name: string): number => {
  const found = KINDS.findIndex((prefix) => name.startsWith(prefix));
  return found === -1 ? KINDS.length : found;
};

const groupsOf = (meta: MartsMeta) => {
  const names = Object.keys(meta.tables);
  const taken = new Set<string>();
  const groups = GROUPS.map(({ label, has }) => {
    const members = names.filter((n) => !taken.has(n) && has(n));
    members.forEach((n) => taken.add(n));
    return { label, members };
  });
  groups.push({ label: "Reference", members: names.filter((n) => !taken.has(n)) });
  // The three modeling kinds stay together inside a group, then alphabetical within
  // a kind. Alphabetical rather than by size because the list is something a reader
  // looks a known name up in, and only a sorted list can be scanned that way -- size
  // is on every row for the reader who wants it.
  for (const group of groups) {
    group.members.sort((a, b) => kindRank(a) - kindRank(b) || a.localeCompare(b));
  }
  return groups.filter((g) => g.members.length > 0);
};

const megabytes = (bytes: number): string =>
  bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`;

/** The two things nobody can infer from a column list, and nothing else. */
function Primer() {
  return (
    <div
      className="prose"
      style={{
        color: "var(--text-dim)",
        fontSize: 12,
        lineHeight: 1.6,
        borderBottom: "1px solid var(--hairline)",
        paddingBottom: 12,
        marginBottom: 14,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <div>
        Factions are numbered <strong style={{ color: "var(--text)" }}>0</strong> uncaptured,{" "}
        <strong style={{ color: "var(--legion)" }}>1</strong> Legion,{" "}
        <strong style={{ color: "var(--swarm)" }}>2</strong> Swarm,{" "}
        <strong style={{ color: "var(--faceless)" }}>3</strong> Faceless.
      </div>
      <div>Deltas compare a zone to its own previous observation.</div>
    </div>
  );
}

function TableList({ meta, onPick }: { meta: MartsMeta | null; onPick: (name: string) => void }) {
  if (meta === null) return null;
  return (
    <aside
      className="query-tables"
      style={{
        flex: "0 0 280px",
        maxWidth: "100%",
        overflowY: "auto",
        borderRight: "1px solid var(--hairline)",
        padding: "12px 16px",
      }}
    >
      <div className="eyebrow" style={{ marginBottom: 10 }}>
        Tables
      </div>
      <Primer />
      {groupsOf(meta).map((group) => (
        <section key={group.label} style={{ marginBottom: 18 }}>
          <div
            className="eyebrow"
            style={{ marginBottom: 8, color: "var(--text-dim)", fontSize: 10 }}
          >
            {group.label}
          </div>
          {group.members.map((name) => {
            const table = meta.tables[name];
            return (
              <div key={name} style={{ marginBottom: 8 }}>
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => onPick(name)}
                    title={`select * from ${name} limit 100`}
                    style={{ padding: 0, color: "var(--text)", textAlign: "left" }}
                  >
                    {name}
                  </button>
                  <span
                    className="tabular"
                    style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}
                  >
                    {count(table.rows)} · {megabytes(table.bytes)}
                  </span>
                </div>
                <details style={{ marginTop: 2 }}>
                  <summary style={{ cursor: "pointer", listStyle: "none", fontSize: 11, color: "var(--text-dim)" }}>
                    columns
                  </summary>
                <div
                  style={{
                    paddingLeft: 12,
                    fontSize: 12,
                    lineHeight: 1.5,
                    overflowWrap: "anywhere",
                  }}
                >
                  {table.description && (
                    <p className="prose" style={{ color: "var(--text)", margin: "4px 0 8px" }}>
                      {table.description}
                    </p>
                  )}
                  <div style={{ color: "var(--text-dim)", marginBottom: 8 }}>
                    Filter on <code>{table.sort[0]}</code> to read less of this table.
                  </div>
                  {table.columns.map((c) => (
                    <div key={c.name} style={{ marginBottom: c.description ? 6 : 0 }}>
                      <span style={{ color: "var(--text-dim)" }}>
                        {c.name} {c.type}
                      </span>
                      {c.description && (
                        <div className="prose" style={{ color: "var(--text-dim)", opacity: 0.85 }}>
                          {c.description}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                </details>
              </div>
            );
          })}
        </section>
      ))}
    </aside>
  );
}

interface EditorProps {
  sql: string;
  onChange: (sql: string) => void;
  onRun: () => void;
  onCopyLink: () => void;
  onDownload: () => void;
  ready: boolean;
  running: boolean;
  status: string | null;
  hasResult: boolean;
  copied: boolean;
}

function Editor(props: EditorProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      props.onRun();
    }
  };
  return (
    <div style={panel}>
      <textarea
        id="sql-editor"
        value={props.sql}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={onKeyDown}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={8}
        aria-label="SQL"
        style={{
          width: "100%",
          resize: "vertical",
          font: "inherit",
          color: "var(--text)",
          background: "var(--ink-raised)",
          border: "1px solid var(--hairline)",
          borderRadius: 3,
          padding: 10,
          lineHeight: 1.5,
        }}
      />
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 12, marginTop: 8 }}>
        <button type="button" onClick={props.onRun} disabled={!props.ready || props.running} style={buttonStyle}>
          {props.running ? "Running…" : "Run"}
        </button>
        <button type="button" onClick={props.onCopyLink} disabled={!props.ready} style={buttonStyle}>
          {props.copied ? "Copied" : "Copy link"}
        </button>
        <button type="button" onClick={props.onDownload} disabled={!props.hasResult} style={buttonStyle}>
          Download CSV
        </button>
        <span className="tabular" style={{ color: "var(--text-dim)" }}>
          {props.ready ? props.status : "Loading DuckDB…"}
        </span>
      </div>
    </div>
  );
}

function ErrorPanel({ message, hint }: { message: string; hint?: string }) {
  return (
    <pre
      style={{
        margin: 0,
        padding: "12px 16px",
        whiteSpace: "pre-wrap",
        color: "var(--legion)",
        background: "var(--ink-raised)",
        borderBottom: "1px solid var(--hairline)",
      }}
    >
      {message}
      {hint ? `\n\n${hint}` : ""}
    </pre>
  );
}

const cellStyle: CSSProperties = {
  padding: "4px 12px",
  borderBottom: "1px solid var(--hairline)",
  whiteSpace: "nowrap",
  textAlign: "left",
};

function ResultsGrid({ table }: { table: ResultTable }) {
  const columns = columnsOf(table);
  const rows = Math.min(table.numRows, DISPLAY_CAP);
  if (rows === 0) {
    return <div style={{ padding: "12px 16px", color: "var(--text-dim)", fontSize: 12 }}>No rows.</div>;
  }
  const indices = Array.from({ length: rows }, (_, i) => i);
  return (
    <table style={{ borderCollapse: "collapse", fontSize: 12 }}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th
              key={c.name}
              className={numeric(c.kind) ? "eyebrow tabular" : "eyebrow"}
              style={{
                ...cellStyle,
                position: "sticky",
                top: 0,
                background: "var(--ink-raised)",
                textAlign: numeric(c.kind) ? "right" : "left",
              }}
            >
              {c.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {indices.map((r) => (
          <tr key={r}>
            {columns.map((c) => {
              const text = formatCell(c.get(r), c);
              return (
                <td
                  key={c.name}
                  className={numeric(c.kind) ? "tabular" : undefined}
                  style={{
                    ...cellStyle,
                    textAlign: numeric(c.kind) ? "right" : "left",
                    color: text === null ? "var(--text-dim)" : undefined,
                  }}
                >
                  {text ?? "∅"}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const statusFor = (
  result: QueryResult | null,
  csvNote: string | null,
  running: boolean,
  queued: boolean,
): string | null => {
  if (running) return queued ? "Running… · 1 queued" : "Running…";
  if (result === null) return null;
  const n = result.table.numRows;
  const parts = [`${count(n)} rows · ${Math.round(result.elapsedMs)} ms`];
  if (n > DISPLAY_CAP) parts.push(`showing first ${count(DISPLAY_CAP)} of ${count(n)} rows`);
  if (csvNote) parts.push(csvNote);
  return parts.join(" · ");
};

const csvNoteFor = (rows: number): string | null =>
  rows > CSV_CAP ? `CSV holds the first ${count(CSV_CAP)} of ${count(rows)} rows` : null;

// Only a developer's build points at localhost; a visitor to the site must not be
// told to start a dev server.
const BOOT_HINT = DATA_ROOT.startsWith("http://localhost")
  ? "Locally, `npm run data` must be running in web/ so dist/marts is served on :3002. Reload once it is."
  : undefined;

function Errors({ bootError, error }: { bootError: string | null; error: string | null }) {
  return (
    <>
      {bootError && <ErrorPanel message={bootError} hint={BOOT_HINT} />}
      {error && <ErrorPanel message={error} />}
    </>
  );
}

function sqlPermalink(sql: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set("sql", sql);
  return url.toString();
}

export default function QueryConsole() {
  const { warehouse, bootError } = useWarehouse();
  const { run, running, queued, result, error } = useQuery(warehouse);
  const [sql, setSql] = useState(STARTER_SQL);
  const [csvNote, setCsvNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const autoRan = useRef(false);
  const meta = warehouse?.meta ?? null;

  // Read ?sql= after mount to avoid a hydration mismatch, then auto-run.
  useEffect(() => {
    if (!warehouse || autoRan.current) return;
    autoRan.current = true;
    const param = new URLSearchParams(window.location.search).get("sql");
    const query = param ?? sql;
    if (param) setSql(param);
    void run(query);
  }, [warehouse]); // eslint-disable-line react-hooks/exhaustive-deps

  const onRun = () => {
    setCsvNote(null);
    window.history.replaceState(null, "", sqlPermalink(sql));
    void run(sql);
  };
  const onCopyLink = () => {
    navigator.clipboard.writeText(sqlPermalink(sql)).then(
      () => { setCopied(true); setTimeout(() => setCopied(false), 1500); },
      () => { setCopied(false); },
    );
  };
  const onDownload = () => {
    if (result === null) return;
    downloadCsv(result.table);
    setCsvNote(csvNoteFor(result.table.numRows));
  };

  return (
    <main style={{ height: "100dvh", display: "flex", flexDirection: "column", background: "var(--ink)" }}>
      <style>{`
        @media (max-width: 640px) {
          .query-tables { flex: 1 1 100% !important; border-right: none !important; border-top: 1px solid var(--hairline); }
          .query-section { max-height: none !important; }
          input, select, textarea { font-size: 16px !important; }
        }
      `}</style>
      <Header meta={meta} loading={meta === null && bootError === null} />
      {/* flex-wrap makes this a multi-line container, and a flex line takes its cross
          size from its content -- align-items:stretch never applies. Without the
          maxHeight below, the section grows to the full height of its table, the
          results pane inherits that height and its overflow:auto never engages, and
          the rows past the first screen are unreachable. The row scrolls as the
          backstop for the narrow layout, where two capped lines still overflow. */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexWrap: "wrap", overflow: "auto" }}>
        <section className="query-section" style={{ flex: "1 1 320px", minWidth: 0, maxHeight: "100%", display: "flex", flexDirection: "column" }}>
          <TemplateForm
            meta={meta}
            warehouse={warehouse}
            onGenerate={(generated) => {
              setSql(generated);
              setCsvNote(null);
              window.history.replaceState(null, "", sqlPermalink(generated));
              void run(generated);
            }}
          />
          <Editor
            sql={sql}
            onChange={setSql}
            onRun={onRun}
            onCopyLink={onCopyLink}
            onDownload={onDownload}
            ready={meta !== null}
            running={running}
            status={statusFor(result, csvNote, running, queued)}
            hasResult={result !== null}
            copied={copied}
          />
          <Errors bootError={bootError} error={error} />
          <div style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
            {result && <ResultsGrid table={result.table} />}
          </div>
        </section>
        <TableList meta={meta} onPick={(name) => {
          const q = `select * from ${name} limit 100`;
          setSql(q);
          setCsvNote(null);
          void run(q);
        }} />
      </div>
    </main>
  );
}
