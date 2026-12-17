"""The API's database as SQL files: ``data/raw`` -> ``dist/api/*.sql``.

A full rebuild, for a local copy, the first load and a schema change. `npm run load` in `api/`
runs the files in name order against D1. The nightly uses `api_sync`, which sends only what is new.
"""

from __future__ import annotations

import logging
import shutil
import time
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import duckdb

from . import config
from .profiles import MEDALS

log = logging.getLogger(__name__)

ATLANTIS_TABLES = ("atlantis_tournaments", "atlantis_zones", "atlantis_readings")

SCHEMA = config.ROOT / "api" / "schema.sql"
OUT = config.ROOT / "dist" / "api"

# D1 rejects a statement over 100,000 bytes.
MAX_STATEMENT_BYTES = 90_000
# Wrangler reads a local file into one string, which Node caps at about 512 MB.
MAX_FILE_BYTES = 50_000_000

# The columns zones and events share, floored because a cast rounds 23:59:59.5 into the next day.
_STATE = """
    ZoneControlState as control, LegionCount as legion, SwarmCount as swarm,
    FacelessCount as faceless, epoch_us(DateCapturedUtc) // 1000000 as captured_at,
    epoch_us(LastUpdateDateUtc) // 1000000 as observed_at
"""


def _quote(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def _literal(value: object) -> str:
    if value is None:
        return "NULL"
    return _quote(value) if isinstance(value, str) else repr(value)


def open_record(raw: Path = config.RAW) -> tuple[duckdb.DuckDBPyConnection, date]:
    """A connection holding the record, and the newest complete day its `events` reach."""
    con = duckdb.connect()
    con.execute(
        f"create view changelog as select ZoneId as zone_id, LastUpdateDateUtc as ts, {_STATE} "
        f"from read_parquet('{raw}/changelog/*/*.parquet')"
    )
    con.execute(f"create view raw_zones as from read_parquet('{raw}/zones/zones.parquet')")

    newest_complete = _newest_complete_day(con)
    con.execute(
        "create table events as from changelog where ts < ?", [newest_complete + timedelta(days=1)]
    )
    con.execute(
        "create view leaderboards as select board, strftime(date, '%Y-%m-%d') as day, "
        "lower(player_name) as player_key, rank, player_name, lower(faction), value "
        f"from read_parquet('{raw}/leaderboards/entries.parquet')"
    )
    con.execute(f"create table players as {_players_query(raw)}")
    add_atlantis(con, raw)
    return con, newest_complete


def add_atlantis(con: duckdb.DuckDBPyConnection, raw: Path) -> None:
    """The tournament tables alone, which are all the five-minute job has on disk."""
    folder = f"{raw}/atlantis"
    con.execute(
        "create view atlantis_tournaments as select strftime(Month, '%Y-%m') as month, "
        "epoch_us(EndsAtUtc) // 1000000, StackingDays, BattleDays, lower(Winner) "
        f"from read_parquet('{folder}/tournaments/*.parquet')"
    )
    con.execute(
        "create view atlantis_zones as "
        "select strftime(Month, '%Y-%m') as month, Zone, ZoneName, CubesAllowed::int "
        f"from read_parquet('{folder}/zone_months/*.parquet')"
    )
    con.execute(
        "create view atlantis_readings as select strftime(ObservedAtUtc, '%Y-%m') as month, "
        "epoch_us(ObservedAtUtc) // 1000000 as observed_at, "
        "Zone, LegionCount, SwarmCount, FacelessCount "
        f"from read_parquet('{folder}/zones/*/*.parquet')"
    )


def export_api_db(raw: Path = config.RAW, out: Path = OUT) -> date:
    """Write the load files and return the newest complete day they hold."""
    con, newest_complete = open_record(raw)
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    shutil.copyfile(SCHEMA, out / "000_schema.sql")
    _write_table(con, out, "100_zones", "zones", zones_query())
    _write_table(con, out, "200_events", "events", events_query())
    _write_table(con, out, "300_snapshots", "snapshots", snapshots_query())
    _write_table(con, out, "400_players", "players", "from players")
    _write_table(con, out, "500_leaderboards", "leaderboards", "from leaderboards")
    for table in ATLANTIS_TABLES:
        _write_table(con, out, f"600_{table}", table, f"from {table}")
    log.info("api database through %s written to %s", newest_complete, out)
    return newest_complete


def _newest_complete_day(con: duckdb.DuckDBPyConnection) -> date:
    """The day before the newest event's: a slot spans midnight, so that event's own day is a
    fragment and its presence proves the day before was read whole. Same rule as `plan_slots`."""
    (newest,) = con.execute("select max(ts)::date from changelog").fetchone()
    return newest - timedelta(days=1)


def _players_query(raw: Path) -> str:
    """One row per player: the newest fetch that found a profile, and the newest of any kind."""
    medals = ", ".join(f"{_quote(medal)}: {column}" for medal, column in MEDALS.items())
    medal_count = " + ".join(f"{column}::int" for column in MEDALS.values())
    return f"""
    with fetches as (
        select *, lower(player_name) as player_key
        from read_parquet('{raw}/players/profiles.parquet') where scraped_at is not null
    ),
    checks as (
        select player_key, arg_max(player_name, scraped_at) as name,
            arg_max(found, scraped_at) as found, max(scraped_at) as last_checked_at
        from fetches group by player_key
    ),
    latest as (
        from fetches where found
        qualify row_number() over (partition by player_key order by scraped_at desc) = 1
    )
    select player_key, coalesce(p.display_name, c.name), c.found::int, lower(p.faction), p.level,
        p.status, p.current_rank, p.rank_points,
        strftime(p.current_rank_achieved_on, '%Y-%m-%d'), strftime(p.start_date, '%Y-%m-%d'),
        {medal_count}, case when p.player_key is not null then to_json({{{medals}}})::varchar end,
        epoch_us(c.last_checked_at) // 1000000 as last_checked_at
    from checks c left join latest p using (player_key)
    order by player_key
    """


def zones_query(where: str = "true") -> str:
    return f"""
    select z.ZoneId, z.Description, z.CountryId, z.RegionId, z.Latitude, z.Longitude,
        floor(z.Latitude)::int, coalesce(e.control, 0), coalesce(e.legion, 0),
        coalesce(e.swarm, 0), coalesce(e.faceless, 0), e.captured_at, e.observed_at
    from raw_zones z
    left join (
        from events qualify row_number() over (partition by zone_id order by observed_at desc) = 1
    ) e on e.zone_id = z.ZoneId
    where {where}
    order by z.ZoneId
    """


def events_query(where: str = "true") -> str:
    return f"""
    select zone_id, observed_at, control, legion, swarm, faceless, captured_at
    from events where {where} order by zone_id, observed_at
    """


def snapshots_query(where: str = "true") -> str:
    return f"""
    select strftime(ts, '%Y-%m-%d'), count(*), max(observed_at), {int(time.time())}
    from events where {where} group by 1 order by 1
    """


def insert_statements(
    con: duckdb.DuckDBPyConnection, table: str, query: str
) -> Iterator[str]:
    cursor = con.execute(query)
    # OR REPLACE so that sending the same rows twice leaves one copy.
    head = f"INSERT OR REPLACE INTO {table} VALUES\n"
    rows: list[str] = []
    size = 0
    while batch := cursor.fetchmany(100_000):
        for record in batch:
            row = "(" + ",".join(map(_literal, record)) + ")"
            width = len(row.encode()) + 2
            if rows and size + width > MAX_STATEMENT_BYTES:
                yield head + ",\n".join(rows) + ";\n"
                rows, size = [], 0
            rows.append(row)
            size += width
    if rows:
        yield head + ",\n".join(rows) + ";\n"


def _write_table(
    con: duckdb.DuckDBPyConnection, out: Path, stem: str, table: str, query: str
) -> None:
    part, size, handle = 0, MAX_FILE_BYTES, None
    for statement in insert_statements(con, table, query):
        if size >= MAX_FILE_BYTES:
            if handle:
                handle.close()
            handle = (out / f"{stem}_{part:03d}.sql").open("w", encoding="utf-8")
            part, size = part + 1, 0
        handle.write(statement)
        size += len(statement)
    if handle:
        handle.close()
