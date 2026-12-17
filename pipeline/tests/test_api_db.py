"""The newest day in the history is a fragment, and must not reach the API as a snapshot."""

from datetime import UTC, date, datetime

import polars as pl

from znhstry import api_db, schema


def test_the_sliver_after_midnight_is_left_out(tmp_path):
    changelog = tmp_path / "raw" / "changelog" / "year=2026"
    zones = tmp_path / "raw" / "zones"
    changelog.mkdir(parents=True)
    zones.mkdir(parents=True)
    last_second = datetime(2026, 12, 16, 23, 59, 59)
    sliver = datetime(2026, 12, 17, 0, 0, 5)
    events = {
        "ZoneId": [7, 7],
        "LastUpdateDateUtc": [last_second, sliver],
        "DateCapturedUtc": [None, None],
        "ZoneControlState": [2, 1],
        "LegionCount": [0, 900],
        "SwarmCount": [300, 0],
        "FacelessCount": [0, 0],
    }
    pl.DataFrame(events, schema=schema.CHANGELOG_DTYPES).write_parquet(changelog / "events.parquet")
    zone = {
        "ZoneId": [7], "Description": ["O'Higgins"], "RegionId": [1], "CountryId": [1],
        "ZoneControlState": [1], "DateCapturedUtc": [None], "LastUpdateDateUtc": [sliver],
        "Latitude": [-0.5], "Longitude": [10.0],
        "LegionCount": [900], "SwarmCount": [0], "FacelessCount": [0], "TotalCount": [900],
    }
    pl.DataFrame(zone, schema=schema.ZONE_DTYPES).write_parquet(zones / "zones.parquet")

    out = tmp_path / "api"
    assert api_db.export_api_db(tmp_path / "raw", out) == date(2026, 12, 16)

    at = int(last_second.replace(tzinfo=UTC).timestamp())
    zone_sql = (out / "100_zones_000.sql").read_text()
    assert f"(7,'O''Higgins',1,1,-0.5,10.0,-1,2,0,300,0,NULL,{at})" in zone_sql
    assert (out / "200_events_000.sql").read_text().count("(7,") == 1
    assert "2026-12-17" not in (out / "300_snapshots_000.sql").read_text()
