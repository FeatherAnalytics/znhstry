"""The collection's retry, and what fails a run: a board a week unread, not one bad night."""

from __future__ import annotations

import contextlib
from datetime import UTC, datetime, timedelta

from znhstry import leaderboards


def _portal(monkeypatch, failures: dict[str, int], last_read_days_ago: int = 1) -> list[str]:
    """A portal on which each named board errors that many times; returns the boards asked for."""
    calls: list[str] = []
    today = datetime.now(UTC).date()
    latest = dict.fromkeys(leaderboards.BOARDS, today - timedelta(days=last_read_days_ago))

    def collect(client, board, date):
        calls.append(board)
        if failures.get(board, 0):
            failures[board] -= 1
            raise leaderboards.BoardUnreadable("every retry hit the error page")
        latest[board] = today
        return [{"board": board}], None

    monkeypatch.setattr(leaderboards, "_collect_board", collect)
    monkeypatch.setattr(leaderboards, "_merge", lambda *a: None)
    monkeypatch.setattr(leaderboards, "ensure_tables", lambda: None)
    monkeypatch.setattr(leaderboards, "_latest_readings", lambda: dict(latest))
    monkeypatch.setattr(leaderboards.profiles, "_client", contextlib.nullcontext)
    monkeypatch.setattr(leaderboards.profiles, "login", lambda client: None)
    monkeypatch.setattr(leaderboards.time, "sleep", lambda s: None)
    return calls


def test_failed_boards_are_retried_at_the_end(monkeypatch):
    calls = _portal(monkeypatch, {"bot_kills": 1, "harvest": 1})
    assert leaderboards.collect_leaderboards() == (len(leaderboards.BOARDS), [])
    assert calls[len(leaderboards.BOARDS) :] == ["bot_kills", "harvest"]


def test_a_board_down_tonight_is_left_for_tomorrow(monkeypatch):
    _portal(monkeypatch, {"bot_kills": 2})
    assert leaderboards.collect_leaderboards() == (len(leaderboards.BOARDS) - 1, [])


def test_a_board_a_week_unread_is_reported_stale_beside_what_was_stored(monkeypatch):
    _portal(monkeypatch, {"bot_kills": 2}, last_read_days_ago=8)
    assert leaderboards.collect_leaderboards() == (len(leaderboards.BOARDS) - 1, ["bot_kills"])
