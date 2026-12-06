"""The collection's retry: every board the portal errors on gets a second pass at the end."""

from __future__ import annotations

import contextlib

import pytest

from znhstry import leaderboards


def _portal(monkeypatch, failures: dict[str, int]) -> list[str]:
    """A portal on which each named board errors that many times; returns the boards asked for."""
    calls: list[str] = []

    def collect(client, board, date):
        calls.append(board)
        if failures.get(board, 0):
            failures[board] -= 1
            raise leaderboards.BoardUnreadable("every retry hit the error page")
        return [{"board": board}], None

    monkeypatch.setattr(leaderboards, "_collect_board", collect)
    monkeypatch.setattr(leaderboards, "_merge", lambda *a: None)
    monkeypatch.setattr(leaderboards, "ensure_tables", lambda: None)
    monkeypatch.setattr(leaderboards.profiles, "_client", contextlib.nullcontext)
    monkeypatch.setattr(leaderboards.profiles, "login", lambda client: None)
    monkeypatch.setattr(leaderboards.time, "sleep", lambda s: None)
    return calls


def test_failed_boards_are_retried_at_the_end(monkeypatch):
    calls = _portal(monkeypatch, {"bot_kills": 1, "harvest": 1})
    assert leaderboards.collect_leaderboards() == len(leaderboards.BOARDS)
    assert calls[len(leaderboards.BOARDS) :] == ["bot_kills", "harvest"]


def test_a_board_still_down_after_the_retry_fails_the_run(monkeypatch):
    _portal(monkeypatch, {"bot_kills": 2})
    with pytest.raises(SystemExit, match="bot_kills"):
        leaderboards.collect_leaderboards()
