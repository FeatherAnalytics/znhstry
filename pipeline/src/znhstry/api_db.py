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

from . import config, ingest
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
    for lookup in ("countries", "regions"):
        con.execute(f"create view {lookup} as from read_parquet('{raw}/lookups/{lookup}.parquet')")

    # The newest event's own day is a fragment: a slot spans midnight, and reaching past it is what
    # proves the day before was read whole. Same rule as `plan_slots`.
    newest_complete = ingest.history_max(raw / "changelog") - timedelta(days=1)
    con.execute(
        "create table events as from changelog where ts < ?", [newest_complete + timedelta(days=1)]
    )
    con.execute(
        "create view leaderboards as select board, strftime(date, '%Y-%m-%d') as day, "
        "lower(player_name) as player_key, rank, player_name as name, "
        "lower(faction) as faction, value "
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
        "epoch_us(EndsAtUtc) // 1000000 as ends_at, StackingDays as stacking_days, "
        "BattleDays as battle_days, lower(Winner) as winner "
        f"from read_parquet('{folder}/tournaments/*.parquet')"
    )
    con.execute(
        "create view atlantis_zones as "
        "select strftime(Month, '%Y-%m') as month, Zone as zone, ZoneName as name, "
        "CubesAllowed::int as cubes_allowed "
        f"from read_parquet('{folder}/zone_months/*.parquet')"
    )
    con.execute(
        "create view atlantis_readings as select strftime(ObservedAtUtc, '%Y-%m') as month, "
        "epoch_us(ObservedAtUtc) // 1000000 as observed_at, "
        "Zone as zone, LegionCount as legion, SwarmCount as swarm, FacelessCount as faceless "
        f"from read_parquet('{folder}/zones/*/*.parquet')"
    )


def export_api_db(raw: Path = config.RAW, out: Path = OUT) -> None:
    """Write the load files, in the order they have to run."""
    con, newest_complete = open_record(raw)
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    shutil.copyfile(SCHEMA, out / "000_schema.sql")
    queries = {
        "zones": zones_query(),
        "events": events_query(),
        "players": "from players",
        "leaderboards": "from leaderboards",
        **{table: f"from {table}" for table in ATLANTIS_TABLES},
        # Last, because the API takes a snapshot to mean that everything is loaded.
        "snapshots": snapshots_query(),
    }
    for position, (table, query) in enumerate(queries.items(), start=1):
        _write_table(con, out / f"{position:03d}_{table}", table, query)
    log.info("api database through %s written to %s", newest_complete, out)


def _players_query(raw: Path) -> str:
    """One row per player: the newest fetch that found a profile, and the newest of any kind.
    The same rule as `dim_player`, which needs a warehouse this does not build."""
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
    select player_key, coalesce(p.display_name, c.name) as name, c.found::int as found,
        lower(p.faction) as faction, p.level, lower(p.status) as status,
        p.current_rank, p.rank_points,
        strftime(p.current_rank_achieved_on, '%Y-%m-%d') as current_rank_achieved_on,
        strftime(p.start_date, '%Y-%m-%d') as start_date, {medal_count} as medals_earned,
        case when p.player_key is not null then to_json({{{medals}}})::varchar end as medals,
        epoch_us(p.scraped_at) // 1000000 as profile_fetched_at,
        epoch_us(c.last_checked_at) // 1000000 as last_checked_at
    from checks c left join latest p using (player_key)
    order by player_key
    """


def zones_query(where: str = "true", through: str | None = None) -> str:
    """Zones as they stood at the end of the day `through`, or of the whole record.

    A top-up sends one day at a time, and a zone must not show a later day's bots under an
    earlier snapshot if the run stops in between.
    """
    before = f"where ts < date '{through}' + 1" if through else ""
    # Regions on RegionId alone: adding the country drops zones whose two disagree upstream.
    return f"""
    select z.ZoneId as zone_id, z.Description as description, z.CountryId as country_id,
        c.Description as country, z.RegionId as region_id, r.description as region,
        z.Latitude as latitude, z.Longitude as longitude,
        floor(z.Latitude)::int as lat_band, coalesce(e.control, 0) as control,
        coalesce(e.legion, 0) as legion, coalesce(e.swarm, 0) as swarm,
        coalesce(e.faceless, 0) as faceless, e.captured_at, e.observed_at as updated_at
    from raw_zones z
    left join countries c on c.countryid = z.CountryId
    left join regions r on r.regionid = z.RegionId
    left join (
        from events {before}
        qualify row_number() over (partition by zone_id order by observed_at desc) = 1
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
    select strftime(ts, '%Y-%m-%d') as day, count(*) as zone_updates,
        max(observed_at) as last_update_at, {int(time.time())} as loaded_at
    from events where {where} group by 1 order by 1
    """


def insert_statements(
    con: duckdb.DuckDBPyConnection, table: str, query: str
) -> Iterator[str]:
    cursor = con.execute(query)
    columns = ", ".join(column[0] for column in cursor.description)
    # OR REPLACE so that sending the same rows twice leaves one copy.
    head = f"INSERT OR REPLACE INTO {table} ({columns}) VALUES\n"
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


def _write_table(con: duckdb.DuckDBPyConnection, stem: Path, table: str, query: str) -> None:
    written = 0
    for statement in insert_statements(con, table, query):
        part = written // MAX_FILE_BYTES
        with Path(f"{stem}_{part:03d}.sql").open("a", encoding="utf-8") as handle:
            handle.write(statement)
        written += len(statement)
