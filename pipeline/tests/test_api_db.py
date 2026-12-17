"""The API database: what a rebuild holds, and that a nightly top-up lands in the same place."""

import sqlite3
from datetime import datetime

import polars as pl
import pytest

from znhstry import api_db, api_sync, schema

LAST_SECOND = datetime(2026, 12, 16, 23, 59, 59)


def write_raw(raw, events):
    """`events` is (zone, when, control, legion, swarm), and each zone's newest is its state."""
    changelog = raw / "changelog" / "year=2026"
    changelog.mkdir(parents=True, exist_ok=True)
    (raw / "zones").mkdir(exist_ok=True)
    log = pl.DataFrame(
        [(z, at, None, control, legion, swarm, 0) for z, at, control, legion, swarm in events],
        schema=schema.CHANGELOG_DTYPES,
        orient="row",
    )
    log.write_parquet(changelog / "events.parquet")
    newest = log.sort("LastUpdateDateUtc").unique("ZoneId", keep="last")
    newest.with_columns(
        Description=pl.lit("O'Higgins"), RegionId=1, CountryId=1, Latitude=-0.5, Longitude=10.0,
        TotalCount=pl.col("LegionCount") + pl.col("SwarmCount"),
    ).select(pl.col(c).cast(t) for c, t in schema.ZONE_DTYPES.items()).write_parquet(
        raw / "zones" / "zones.parquet"
    )


def rebuild(raw, out):
    db = sqlite3.connect(":memory:")
    db.row_factory = sqlite3.Row
    api_db.export_api_db(raw, out)
    for path in sorted(out.glob("*.sql")):
        db.executescript(path.read_text())
    return db


def contents(db):
    return {
        "zones": db.execute("select * from zones order by zone_id").fetchall(),
        "events": db.execute("select * from events order by zone_id, observed_at").fetchall(),
        "snapshots": db.execute(
            "select day, zone_updates, last_update_at from snapshots"
        ).fetchall(),
    }


def runner(db):
    def run(statements):
        with db:
            return [dict(row) for row in [db.execute(s) for s in statements][-1].fetchall()]

    return run


def test_the_sliver_after_midnight_is_left_out(tmp_path):
    sliver = datetime(2026, 12, 17, 0, 0, 5)
    write_raw(tmp_path, [(7, LAST_SECOND, 2, 0, 300), (7, sliver, 1, 900, 0)])
    held = contents(rebuild(tmp_path, tmp_path / "out"))
    assert [row["day"] for row in held["snapshots"]] == ["2026-12-16"]
    assert len(held["events"]) == 1
    assert (held["zones"][0]["swarm"], held["zones"][0]["legion"]) == (300, 0)


def test_topping_up_matches_a_rebuild(tmp_path):
    before = [
        (7, datetime(2026, 12, 15, 9), 2, 0, 100),
        (7, LAST_SECOND, 2, 0, 300),
        (8, datetime(2026, 12, 17, 0, 0, 5), 1, 50, 0),
    ]
    write_raw(tmp_path, before)
    live = rebuild(tmp_path, tmp_path / "out")

    missed_night = [
        (8, datetime(2026, 12, 17, 18), 1, 70, 0),
        (9, datetime(2026, 12, 18, 12), 3, 0, 0),
        (7, datetime(2026, 12, 19, 0, 0, 3), 1, 5, 0),
    ]
    write_raw(tmp_path, before + missed_night)
    assert api_sync.sync_api_db(tmp_path, runner(live)) == ["2026-12-17", "2026-12-18"]
    assert contents(live) == contents(rebuild(tmp_path, tmp_path / "out"))
    assert api_sync.sync_api_db(tmp_path, runner(live)) == []

    live.execute("delete from events where zone_id = 8")
    with pytest.raises(SystemExit, match="Rebuild"):
        api_sync.sync_api_db(tmp_path, runner(live))
