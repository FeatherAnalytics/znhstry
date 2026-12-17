"""The API's database as SQL files: ``data/raw`` -> ``dist/api/*.sql``.

A full rebuild. `npm run load` in `api/` runs the files in name order against D1.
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

log = logging.getLogger(__name__)

SCHEMA = config.ROOT / "api" / "schema.sql"
OUT = config.ROOT / "dist" / "api"

# D1 rejects a statement over 100,000 bytes.
MAX_STATEMENT_BYTES = 90_000
# Wrangler reads a local file into one string, which Node caps at about 512 MB.
MAX_FILE_BYTES = 50_000_000

# Since 2020 a whole day has never had under 300 updates, while 18 days hold 2 to 19: days
# upstream mostly lost. Earlier years are too thin for a count to tell the two apart.
PARTIAL_BELOW = 100

# The columns zones and events share, floored because a cast rounds 23:59:59.5 into the next day.
_STATE = """
    ZoneControlState as control, LegionCount as legion, SwarmCount as swarm,
    FacelessCount as faceless, epoch_us(DateCapturedUtc) // 1000000 as captured_at,
    epoch_us(LastUpdateDateUtc) // 1000000 as observed_at
"""


def export_api_db(raw: Path = config.RAW, out: Path = OUT) -> date:
    """Write the load files and return the newest complete day they hold."""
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

    snapshots = _SNAPSHOTS.format(partial_below=PARTIAL_BELOW, now=int(time.time()))
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    shutil.copyfile(SCHEMA, out / "000_schema.sql")
    _write_table(con, out, "100_zones", "zones", _ZONES)
    _write_table(con, out, "200_events", "events", _EVENTS)
    _write_table(con, out, "300_snapshots", "snapshots", snapshots)
    log.info("api database through %s written to %s", newest_complete, out)
    return newest_complete


def _newest_complete_day(con: duckdb.DuckDBPyConnection) -> date:
    """The day before the newest event's: a slot spans midnight, so that event's own day is a
    fragment and its presence proves the day before was read whole. Same rule as `plan_slots`."""
    (newest,) = con.execute("select max(ts)::date from changelog").fetchone()
    return newest - timedelta(days=1)


_ZONES = """
    select z.ZoneId, z.Description, z.CountryId, z.RegionId, z.Latitude, z.Longitude,
        floor(z.Latitude)::int, coalesce(e.control, 0), coalesce(e.legion, 0),
        coalesce(e.swarm, 0), coalesce(e.faceless, 0), e.captured_at, e.observed_at
    from raw_zones z
    left join (
        from events qualify row_number() over (partition by zone_id order by observed_at desc) = 1
    ) e on e.zone_id = z.ZoneId
    order by z.ZoneId
"""

_EVENTS = """
    select zone_id, observed_at, control, legion, swarm, faceless, captured_at
    from events order by zone_id, observed_at
"""

_SNAPSHOTS = """
    select strftime(ts, '%Y-%m-%d'), count(*),
        (min(ts) >= '2020-01-01' and count(*) < {partial_below})::int, max(observed_at), {now}
    from events group by 1 order by 1
"""


def _literal(value: object) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, str):
        return "'" + value.replace("'", "''") + "'"
    return repr(value)


def _statements(con: duckdb.DuckDBPyConnection, table: str, query: str) -> Iterator[str]:
    cursor = con.execute(query)
    head = f"INSERT INTO {table} VALUES\n"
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
    for statement in _statements(con, table, query):
        if size >= MAX_FILE_BYTES:
            if handle:
                handle.close()
            handle = (out / f"{stem}_{part:03d}.sql").open("w", encoding="utf-8")
            part, size = part + 1, 0
        handle.write(statement)
        size += len(statement)
    if handle:
        handle.close()
