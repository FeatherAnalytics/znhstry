"""Profile parsing and the refresh queue, the two places a mistake drops data without failing."""

from __future__ import annotations

from datetime import date, datetime
from pathlib import Path

import polars as pl

from znhstry import config, profiles

FIXTURES = Path(__file__).parent / "fixtures"


def test_every_medal_on_the_page_is_read():
    # Trimmed to .page-content: the sidebar names the signed-in account.
    html = (FIXTURES / "profile_poopascoopa.html").read_text(encoding="utf-8")
    row = profiles.parse_profile(html, "poopascoopa")
    assert row["spy"] and row["double_agent"] and row["rogue_agent"]
    assert all(row[column] for column in profiles.MEDALS.values())
    assert (row["level"], row["start_date"]) == (232, date(2012, 12, 20))


def test_queue_refreshes_by_each_players_newest_fetch(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "RAW", tmp_path)
    monkeypatch.setattr(profiles, "PATH", tmp_path / "players" / "profiles.parquet")
    for sub, frame in {
        "battlestats/players/year=2026": pl.DataFrame(
            {"PlayerName": ["x"], "BattleDate": [date(2026, 1, 1)]}
        ),
        "atlantis/leaderboard/2026-01": pl.DataFrame(
            {"PlayerName": ["x"], "ObservedAtUtc": [datetime(2026, 1, 1)]}
        ),
    }.items():
        (tmp_path / sub).mkdir(parents=True)
        frame.write_parquet(tmp_path / sub / "rows.parquet")
    pl.DataFrame(
        {"Date": [date(2026, 1, 1)], "players": [None]},
        schema={"Date": pl.Date, "players": pl.String},
    ).write_parquet(tmp_path / "battlestats" / "battlestats.parquet")
    profiles.PATH.parent.mkdir()
    # "veteran" was fetched first but again since; "x" has only one, older, fetch.
    pl.DataFrame(
        {
            "player_name": ["veteran", "x", "veteran"],
            "scraped_at": [datetime(2026, 1, 1), datetime(2026, 1, 2), datetime(2026, 1, 3)],
            "status": ["Active"] * 3,
        }
    ).write_parquet(profiles.PATH)

    assert profiles._targets(datetime(2026, 1, 4), limit=1) == ["x"]
    assert profiles._targets(datetime(2026, 1, 4), limit=10) == ["x", "veteran"]
