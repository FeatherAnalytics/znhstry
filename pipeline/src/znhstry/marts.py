"""Publish the marts as Parquet, for anything that reads the warehouse from outside the map.

The export under `dist/data` is the map's own format: packed bytes, delta-encoded, sliced
the way the viewer fetches. Nothing else can read it without the decoder. This is the
other shape - one zstd Parquet file per table under `dist/marts/`, uploaded to the bucket
under `marts/`, so `read_parquet('https://.../marts/fct_zone_events.parquet')` works from
any DuckDB with nothing installed and no key. The nightly writes every table; between
nightlies the Atlantis job and the player-refresh batches write their sets in
`config.LIVE_MARTS`.

Every file is written from a query that sorts on a key which is unique for that table.
Uniqueness is what makes the order total, and a total order is what makes the file
deterministic: an unchanged warehouse yields identical bytes, so the upload's ETag skip
holds and a quiet night sends nothing. A sort that leaves ties would re-send hundreds of
megabytes every night for no change, silently. `_assert_total_order` refuses to write one.

The sort key is also the pruning key. Parquet keeps min/max per row group, and a reader
filtering on the leading column skips every group whose range does not cover the value -
over HTTP that is range requests never made. `fct_zone_events` leads with `country_id`
because "one country's history" is the query everything downstream starts from.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import duckdb

from . import config

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Table:
    name: str
    # Unique for the table, so the order is total. Leading column is the pruning column.
    sort: tuple[str, ...]


TABLES = (
    # `(zone_id, observed_at)` is unique across the stream, so `zone_id` closes the key.
    Table("fct_zone_events", ("country_id", "observed_at", "zone_id")),
    # Leads with country so a country filter prunes both sides of the join to events.
    Table("dim_zone", ("country_id", "zone_id")),
    Table("dim_country", ("country_id",)),
    Table("fct_country_daily", ("country_id", "activity_date")),
    Table("fct_global_daily", ("activity_date",)),
    Table("fct_zone_battles", ("battle_date", "battle_report_number")),
    # Every battle report, tournament ones included. `fct_zone_battles` drops those
    # because it has nowhere to draw them; anything counting reports needs this.
    Table("stg_battlestats", ("battle_date", "battle_report_number")),
    Table("stg_atlantis_leaderboard", ("observed_at", "faction", "player_name")),
    Table("stg_atlantis_zones", ("observed_at", "zone")),
    Table("stg_atlantis_zone_months", ("tournament_month", "zone")),
    Table("stg_atlantis_tournaments", ("tournament_month",)),
    Table(
        "fct_atlantis_player_interval",
        ("tournament_month", "faction", "player_name", "observed_at"),
    ),
    Table("fct_atlantis_faction_hourly", ("tournament_month", "faction", "observed_at")),
    Table("fct_atlantis_zone_interval", ("tournament_month", "zone", "observed_at")),
    Table("dim_atlantis_tournament", ("tournament_month",)),
    Table("fct_atlantis_payout", ("tournament_month", "faction", "player_name")),
    Table(
        "fct_atlantis_zone_player_daily",
        ("battle_date", "battle_report_number", "rank", "player_name"),
    ),
    Table("dim_atlantis_tournament_derived", ("tournament_month",)),
    Table(
        "fct_atlantis_player_month_derived",
        ("tournament_month", "faction", "player_name"),
    ),
    Table(
        "fct_atlantis_zone_month_derived",
        ("tournament_month", "triangle", "zone_name"),
    ),
    Table("fct_atlantis_placement", ("tournament_month", "faction", "player_name")),
    Table("dim_atlantis_player", ("player_name",)),
    Table(
        "stg_atlantis_faction_review",
        ("tournament_month", "player_name"),
    ),
    Table("fct_exchange_rate_daily", ("rate_date",)),
    Table("fct_player_profile", ("player_key", "scraped_at")),
    Table("dim_player", ("player_key",)),
    # Leads with the player: "where did this player launch" is its question. A zone or
    # date filter reads more of the file.
    Table("fct_battle_player", ("player_key", "battle_report_number")),
    # Leads with the board, then the date, so a filter on either prunes; player_key closes the key.
    Table("fct_leaderboard_entry", ("board", "date", "player_key")),
    Table("fct_world_totals", ("date",)),
)

# Rows per row group. ~100 groups over the 9.9M-row event table: small enough that a
# country filter reads a few of them, large enough that the footer stays a few KB.
ROW_GROUP_SIZE = 100_000

MANIFEST = "_meta.json"


def _quote(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _select_list(con: duckdb.DuckDBPyConnection, table: str) -> str:
    """Every column by name, with HUGEINT narrowed to BIGINT.

    Sums of BIGINT come out of DuckDB as HUGEINT, and Parquet has no int128: DuckDB
    writes the column as DOUBLE, so a consumer gets floats for bot counts. The largest
    value in the record is nine digits; BIGINT holds nineteen.
    """
    parts = []
    for name, dtype, *_ in con.execute(f"describe {_quote(table)}").fetchall():
        if dtype == "HUGEINT":
            parts.append(f"cast({_quote(name)} as bigint) as {_quote(name)}")
        else:
            parts.append(_quote(name))
    return ", ".join(parts)


def _assert_total_order(con: duckdb.DuckDBPyConnection, table: Table) -> None:
    key = ", ".join(_quote(c) for c in table.sort)
    (dupes,) = con.execute(
        f"select count(*) from (select 1 from {_quote(table.name)} group by {key} "
        f"having count(*) > 1)"
    ).fetchone()
    if dupes:
        raise ValueError(
            f"{table.name}: sort key ({', '.join(table.sort)}) is not unique - "
            f"{dupes:,} duplicate groups. The file would not be deterministic."
        )


def read_dbt_docs() -> dict[str, dict]:
    """Model and column descriptions, from the manifest `dbt build` writes.

    The query console's data dictionary is dbt's own text. Carrying it here rather than
    keeping a second copy is what stops the two from drifting: the string a reader sees
    is the string the tests run against.

    Required, not best-effort. `marts` runs after `dbt build` in the refresh chain, so
    the manifest is always there - and a missing one that returned empty descriptions
    would publish a manifest whose dictionary is silently blank, which reads as "this
    table was never documented" rather than as a broken step.
    """
    path = config.DBT_MANIFEST
    if not path.exists():
        raise FileNotFoundError(
            f"{path} is missing - run `dbt build` (or `dbt parse`) before `marts`, "
            f"or the published dictionary would be empty with nothing to say so."
        )
    manifest = json.loads(path.read_text(encoding="utf-8"))
    docs = {}
    for node in manifest.get("nodes", {}).values():
        if node.get("resource_type") != "model":
            continue
        columns = {
            name: column["description"].strip()
            for name, column in node.get("columns", {}).items()
            if column.get("description", "").strip()
        }
        docs[node["name"]] = {
            "description": node.get("description", "").strip(),
            "columns": columns,
        }
    return docs


# A comma-grouped integer in a description is almost always a row count someone counted
# once. `45,675 rows` and `61,517 rows` were both already wrong by several hundred when
# this guard was written, and a stale count renders exactly as well as a fresh one --
# nothing on the page says it is out of date. Live counts are in the manifest already.
_COUNT = re.compile(r"\d{1,3}(?:,\d{3})+")


def assert_no_hardcoded_counts(docs: dict[str, dict], names: set[str]) -> None:
    offenders = []
    for name in sorted(names):
        entry = docs.get(name, {})
        for where, text in [("description", entry.get("description", ""))] + [
            (f"column {column}", body) for column, body in entry.get("columns", {}).items()
        ]:
            found = _COUNT.findall(text)
            if found:
                offenders.append(f"{name} {where}: {', '.join(found)}")
    if offenders:
        raise ValueError(
            "hardcoded counts in published descriptions:\n  "
            + "\n  ".join(offenders)
            + "\nThe manifest carries live row counts; prose that repeats one goes stale "
            "silently. Say 'most days' rather than a number, or drop the sentence."
        )


def write_table(
    con: duckdb.DuckDBPyConnection, table: Table, out: Path, docs: dict[str, dict]
) -> dict:
    """Write one table as zstd Parquet and return its manifest entry."""
    _assert_total_order(con, table)
    path = out / f"{table.name}.parquet"
    tmp = path.with_name(path.name + ".tmp")
    # Explicit, not DuckDB's default: `fct_zone_events.country_id` is null for a zone
    # missing from `dim_zone`, and a null that sorted wherever the planner put it would
    # move between runs. `group by` in the uniqueness check treats nulls as one value,
    # so the two agree.
    key = ", ".join(f"{_quote(c)} nulls last" for c in table.sort)
    target = str(tmp).replace("'", "''")
    con.execute(
        f"copy (select {_select_list(con, table.name)} from {_quote(table.name)} "
        f"order by {key}) to '{target}' "
        f"(format parquet, compression zstd, row_group_size {ROW_GROUP_SIZE})"
    )
    tmp.replace(path)

    # Types read back from the file, not from the warehouse, so the manifest describes
    # what a consumer will see - BIGINT where HUGEINT was narrowed.
    source = str(path).replace("'", "''")
    entry_docs = docs.get(table.name, {})
    column_docs = entry_docs.get("columns", {})
    columns = []
    for name, dtype, *_ in con.execute(
        f"describe select * from read_parquet('{source}')"
    ).fetchall():
        column = {"name": name, "type": dtype}
        # Only where one exists: an empty string would render as a documented column
        # with nothing in it, which is worse than an undocumented one.
        if name in column_docs:
            column["description"] = column_docs[name]
        columns.append(column)
    (rows,) = con.execute(f"select count(*) from read_parquet('{source}')").fetchone()
    return {
        "path": path.name,
        "rows": rows,
        "bytes": path.stat().st_size,
        "sort": list(table.sort),
        "description": entry_docs.get("description", ""),
        "columns": columns,
    }


def _checked_docs(tables: Iterable[Table]) -> dict[str, dict]:
    """The dbt docs, refusing a table the console would have to list as a blank entry."""
    names = {t.name for t in tables}
    docs = read_dbt_docs()
    undocumented = sorted(n for n in names if not docs.get(n, {}).get("description"))
    if undocumented:
        raise ValueError(
            "published without a dbt description: "
            + ", ".join(undocumented)
            + " - the console lists every mart, so an undocumented one is a blank "
            "entry a reader cannot interpret. Add it in the model's yml."
        )
    assert_no_hardcoded_counts(docs, names)
    return docs


def export_marts(out: Path | None = None) -> None:
    out = out or config.MARTS_OUT
    out.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(config.DUCKDB_PATH), read_only=True)
    try:
        names = {t.name for t in TABLES}
        # A table dropped from TABLES must not linger: the upload sends the directory.
        for stale in out.iterdir():
            if stale.suffix == ".tmp" or (stale.suffix == ".parquet" and stale.stem not in names):
                stale.unlink()

        docs = _checked_docs(TABLES)

        tables = {}
        for table in TABLES:
            entry = write_table(con, table, out, docs)
            tables[table.name] = entry
            log.info(
                "%-26s %s rows  %s MB",
                table.name,
                f"{entry['rows']:,}",
                f"{entry['bytes'] / 1e6:.1f}",
            )

        (newest,) = con.execute("select max(activity_date) from fct_zone_events").fetchone()
    finally:
        con.close()

    # Last, so a reader that finds the manifest finds every file it names. No timestamp:
    # an unchanged warehouse must yield an identical manifest.
    manifest = {"newest_event_date": newest.isoformat(), "tables": tables}
    tmp = out / (MANIFEST + ".tmp")
    tmp.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    tmp.replace(out / MANIFEST)
    log.info("marts complete: %s tables under %s", len(tables), out)


def export_live_marts(live: str, out: Path | None = None) -> None:
    """Write one between-nightlies set of marts and their manifest entries, and nothing else.

    The job's warehouse holds only that set's build, so this must not touch a table outside
    it. The entries go to their own file because the published manifest also describes marts
    this run cannot see: `upload_live_marts` patches them into it.
    """
    names = config.LIVE_MARTS[live]
    out = out or config.live_marts_out(live)
    tables = [t for t in TABLES if t.name in names]
    if len(tables) != len(names):
        raise ValueError(f"LIVE_MARTS[{live!r}] names a table TABLES does not: {names}")
    out.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(config.DUCKDB_PATH), read_only=True)
    try:
        docs = _checked_docs(tables)
        entries = {table.name: write_table(con, table, out, docs) for table in tables}
    finally:
        con.close()

    # Last, so the upload can tell a finished run from one that died part way.
    tmp = out / (config.LIVE_ENTRIES + ".tmp")
    tmp.write_text(json.dumps(entries, indent=2) + "\n", encoding="utf-8")
    tmp.replace(out / config.LIVE_ENTRIES)
    log.info("live %s marts complete: %s tables under %s", live, len(entries), out)
