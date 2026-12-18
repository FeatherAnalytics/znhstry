"""The API database: what a rebuild holds, and that a nightly top-up lands in the same place."""

import sqlite3
from datetime import date, datetime

import polars as pl
import pytest

from znhstry import api_db, api_sync, leaderboards, profiles, schema

LAST_SECOND = datetime(2026, 12, 16, 23, 59, 59)
ATLANTIS_ZONES = ("Prime", "Legion 1")


def write_raw(raw, events):
    """`events` is (zone, when, control, legion, swarm), and each zone's newest is its state."""
    changelog = raw / "changelog" / "year=2026"
    changelog.mkdir(parents=True, exist_ok=True)
    (raw / "zones").mkdir(exist_ok=True)
    (raw / "lookups").mkdir(exist_ok=True)
    pl.DataFrame({"countryid": [1], "Code": ["CL"], "Description": ["Chile"]}).write_parquet(
        raw / "lookups" / "countries.parquet"
    )
    pl.DataFrame({"countryid": [1], "regionid": [1], "description": ["Maule"]}).write_parquet(
        raw / "lookups" / "regions.parquet"
    )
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


def write_players(raw, fetches, standings):
    """`fetches` is (name, when, found, level) and `standings` is (day, name, rank, value)."""
    (raw / "players").mkdir(exist_ok=True)
    (raw / "leaderboards").mkdir(exist_ok=True)
    rows = [
        {"player_name": name, "scraped_at": at, "found": found, "level": level, "spy": found}
        for name, at, found, level in fetches
    ]
    pl.DataFrame(rows, schema=profiles.SCHEMA).write_parquet(raw / "players" / "profiles.parquet")
    pl.DataFrame(
        [("world", day, rank, name, "Swarm", value) for day, name, rank, value in standings],
        schema=leaderboards.ENTRIES_SCHEMA,
        orient="row",
    ).write_parquet(raw / "leaderboards" / "entries.parquet")


def write_atlantis(raw, readings):
    """`readings` is (when, swarm) for each of the two zones, in December 2026."""
    december, ends = date(2026, 12, 1), datetime(2026, 12, 6)
    tables = {
        "tournaments": ([(december, 1, 4, ends, None, "portal")], "ATLANTIS_TOURNAMENT_DTYPES"),
        "zone_months": (
            [(december, zone, zone, False) for zone in ATLANTIS_ZONES],
            "ATLANTIS_ZONE_MONTH_DTYPES",
        ),
        "zones/year=2026": (
            [(at, z, swarm, 0, 0, "portal") for at, swarm in readings for z in ATLANTIS_ZONES],
            "ATLANTIS_ZONE_DTYPES",
        ),
    }
    for folder, (rows, dtypes) in tables.items():
        path = raw / "atlantis" / folder
        path.mkdir(parents=True, exist_ok=True)
        frame = pl.DataFrame(rows, schema=getattr(schema, dtypes), orient="row")
        frame.write_parquet(path / "rows.parquet")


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
        "players": db.execute("select * from players").fetchall(),
        "leaderboards": db.execute("select * from leaderboards").fetchall(),
        "tournaments": db.execute("select * from atlantis_tournaments").fetchall(),
        "atlantis_zones": db.execute("select * from atlantis_zones").fetchall(),
        "readings": db.execute("select * from atlantis_readings").fetchall(),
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
    write_players(tmp_path, [], [])
    write_atlantis(tmp_path, [])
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
    checked = [("Ada", datetime(2026, 12, 1), True, 99), ("Bo", datetime(2026, 12, 2), True, 5)]
    first_board = [(date(2026, 12, 16), "Ada", 1, 900)]
    write_players(tmp_path, checked, first_board)
    early = [(datetime(2026, 12, 5, 10), 5)]
    write_atlantis(tmp_path, early)
    live = rebuild(tmp_path, tmp_path / "out")

    missed_night = [
        (8, datetime(2026, 12, 17, 18), 1, 70, 0),
        (9, datetime(2026, 12, 18, 12), 3, 0, 0),
        (7, datetime(2026, 12, 19, 0, 0, 3), 1, 5, 0),
    ]
    write_raw(tmp_path, before + missed_night)
    # Ada levels up, Bo's page is gone but the last profile stands, and Cy is new.
    later = [
        ("ADA", datetime(2026, 12, 18), True, 100),
        ("Bo", datetime(2026, 12, 18), False, None),
        ("Cy", datetime(2026, 12, 18), False, None),
    ]
    second_board = [(date(2026, 12, 18), "Bo", 1, 950), (date(2026, 12, 18), "Ada", 2, 900)]
    write_players(tmp_path, checked + later, first_board + second_board)
    assert api_sync.sync_api_db(tmp_path, runner(live)) == ["2026-12-17", "2026-12-18"]
    # The five-minute job's send, then a nightly whose copy of the tournament is older.
    write_atlantis(tmp_path, [*early, (datetime(2026, 12, 5, 10, 5), 9)])
    assert api_sync.sync_atlantis(tmp_path, runner(live)) == 1
    write_atlantis(tmp_path, early)
    assert api_sync.sync_api_db(tmp_path, runner(live)) == []
    write_atlantis(tmp_path, [*early, (datetime(2026, 12, 5, 10, 5), 9)])
    levels = live.execute("select player_key, level, found from players order by 1").fetchall()
    assert [tuple(row) for row in levels] == [("ada", 100, 1), ("bo", 5, 0), ("cy", None, 0)]
    assert contents(live) == contents(rebuild(tmp_path, tmp_path / "out"))
    assert api_sync.sync_api_db(tmp_path, runner(live)) == []

    live.execute("delete from events where zone_id = 8")
    with pytest.raises(SystemExit, match="Rebuild"):
        api_sync.sync_api_db(tmp_path, runner(live))


def test_a_top_up_stopped_anywhere_resumes_to_match_a_rebuild(tmp_path, monkeypatch):
    # One row a statement and one statement a request, so a run can stop between any two rows.
    monkeypatch.setattr(api_db, "MAX_STATEMENT_BYTES", 1)
    monkeypatch.setattr(api_sync, "STATEMENTS_PER_REQUEST", 1)
    monkeypatch.setattr(api_sync, "READINGS_PER_REQUEST", 1)
    write_raw(tmp_path, [(7, datetime(2026, 12, 15, 9), 2, 0, 100), (7, LAST_SECOND, 2, 0, 200)])
    write_players(tmp_path, [(name, datetime(2026, 12, 1), True, 10) for name in "abcdef"], [])
    write_atlantis(tmp_path, [(datetime(2026, 12, 5, 10), 5)])
    live = rebuild(tmp_path, tmp_path / "out")

    write_raw(
        tmp_path,
        [
            (7, datetime(2026, 12, 15, 9), 2, 0, 100),
            (7, LAST_SECOND, 2, 0, 200),
            (7, datetime(2026, 12, 17, 12), 2, 0, 900),
            (7, datetime(2026, 12, 18, 9), 2, 0, 950),
            (8, datetime(2026, 12, 18, 12), 1, 50, 0),
            (7, datetime(2026, 12, 19, 0, 0, 3), 1, 5, 0),
        ],
    )
    # Checked in the opposite order to their names, which is the order a rebuild writes them in.
    refreshed = [(name, datetime(2026, 12, 18, 0, i), True, 11) for i, name in enumerate("fedcba")]
    write_players(tmp_path, refreshed, [(date(2026, 12, 18), name, 1, 9) for name in "abc"])
    write_atlantis(tmp_path, [(datetime(2026, 12, 5, 10, m), max(m, 5)) for m in range(0, 30, 5)])

    send = runner(live)
    budget = 0
    days_landed = set()

    def stopping(statements):
        nonlocal budget
        if statements[0].startswith("INSERT"):
            budget -= 1
            if budget < 0:
                raise ConnectionError
        rows = send(statements)
        # Once more as each day lands: the stop that leaves a snapshot with later days unsent.
        if "INTO events" in statements[0] and statements[0] not in days_landed:
            days_landed.add(statements[0])
            raise ConnectionError
        return rows

    # No zone ahead of the newest snapshot, and no tournament reading short of a zone.
    broken = (
        "select (select count(*) from zones where updated_at >= "
        "(select unixepoch(max(day), '+1 day') from snapshots)) + (select count(*) from "
        "(select 1 from atlantis_readings group by observed_at having count(*) <> 2))"
    )
    # A longer run each time, so the stopping points vary and the last run finishes.
    for allowed in range(100):
        budget = allowed
        try:
            api_sync.sync_api_db(tmp_path, stopping)
            break
        except ConnectionError:
            assert live.execute(broken).fetchone()[0] == 0
    assert len(days_landed) == 3
    assert contents(live) == contents(rebuild(tmp_path, tmp_path / "out"))
