"""Bring the live API database up to the record, sending only the days it lacks.

Through D1's query endpoint rather than a file import: an import takes the database offline
while it runs, and a night is a few hundred kilobytes.
"""

from __future__ import annotations

import logging
import os
import time
from collections.abc import Callable
from pathlib import Path

import duckdb
import httpx

from . import api_db, config

log = logging.getLogger(__name__)

DATABASE = "znhstry-api"
D1_API = "https://api.cloudflare.com/client/v4/accounts/{account}/d1/database"
TIMEOUT = 60.0
ATTEMPTS = 4

# Keeps one request near a megabyte when every player is new.
STATEMENTS_PER_REQUEST = 10
# About 600 KB. A request is one transaction, so a reading sent whole is never served short.
READINGS_PER_REQUEST = 500

# Runs the statements in order as one batch and returns the last one's rows.
Run = Callable[[list[str]], list[dict]]


def sync_api_db(raw: Path = config.RAW, run: Run | None = None) -> list[str]:
    """Send every day whose update count differs from D1's. Returns the days sent."""
    run = run or _connect()
    con, newest = api_db.open_record(raw)

    held = {row["day"]: row["zone_updates"] for row in run(["SELECT * FROM snapshots"])}
    if not held:
        raise SystemExit("the API database is empty - run the 'Rebuild the API database' workflow")
    days = [
        day
        for day, updates in con.execute(
            "select strftime(ts, '%Y-%m-%d'), count(*) from events group by 1 order by 1"
        ).fetchall()
        if held.get(day) != updates
    ]
    # Past the ring something is wrong that a top-up should not paper over.
    if len(days) > config.RING_SLOTS:
        raise SystemExit(f"{len(days)} days differ - run the 'Rebuild the API database' workflow")

    through = max(held)
    (top,) = run(["SELECT max(zone_id) AS id FROM zones"])
    _send(con, run, "zones", api_db.zones_query(f"z.ZoneId > {top['id']}", through))
    (checked,) = run(["SELECT coalesce(max(last_checked_at), 0) AS at FROM players"])
    # One job writes profiles, so the times they were checked only move on. Oldest first and
    # from the newest time D1 holds, not after it: a run that stops part way then resumes where
    # it stopped, instead of taking the newest row it sent to mean the rest arrived.
    unsent = f"last_checked_at >= {checked['at']} order by last_checked_at, player_key"
    _send(con, run, "players", f"from players where {unsent}")
    _send_leaderboards(con, run)
    _send_atlantis(con, run)
    # Last, because the API takes a new snapshot to mean the whole night has landed.
    for day in days:
        # A corrected older day must not roll its zones back to how they stood then.
        run(_day_statements(con, day, max(day, through)))
        log.info("api: sent %s", day)
    _check_totals(con, run)
    log.info("api: %d day(s) sent, database is through %s", len(days), newest)
    return days


def sync_atlantis(raw: Path = config.RAW, run: Run | None = None) -> int:
    """The tournament alone, after each five-minute collection. Returns the readings sent."""
    con = duckdb.connect()
    api_db.add_atlantis(con, raw)
    (month,) = con.execute("select max(month) from atlantis_readings").fetchone()
    return _send_atlantis(con, run or _connect(), f"month = '{month}'")


def _day_statements(con: duckdb.DuckDBPyConnection, day: str, through: str) -> list[str]:
    """One day's events, the zones they touched as of `through`, and its snapshot, as one batch."""
    on_day = f"ts >= date '{day}' and ts < date '{day}' + 1"
    touched = f"z.ZoneId in (select zone_id from events where {on_day})"
    return [
        *api_db.insert_statements(con, "events", api_db.events_query(on_day)),
        *api_db.insert_statements(con, "zones", api_db.zones_query(touched, through)),
        *api_db.insert_statements(con, "snapshots", api_db.snapshots_query(on_day)),
    ]


def _send(con: duckdb.DuckDBPyConnection, run: Run, table: str, query: str) -> None:
    statements = list(api_db.insert_statements(con, table, query))
    for start in range(0, len(statements), STATEMENTS_PER_REQUEST):
        run(statements[start : start + STATEMENTS_PER_REQUEST])


def _send_leaderboards(con: duckdb.DuckDBPyConnection, run: Run) -> None:
    """Every reading of a board D1 does not hold whole."""
    by_reading = "SELECT board, day, count(*) AS n FROM leaderboards GROUP BY board, day"
    held = {(row["board"], row["day"]): row["n"] for row in run([by_reading])}
    for board, day, count in con.execute(by_reading + " ORDER BY day, board").fetchall():
        if held.get((board, day)) != count:
            where = f"board = '{board}' and day = '{day}'"
            _send(con, run, "leaderboards", f"from leaderboards where {where}")


def _send_atlantis(con: duckdb.DuckDBPyConnection, run: Run, where: str = "true") -> int:
    """Readings D1 lacks, after the tournament rows that describe them.

    Not in `_check_totals`: the nightly's copy can be older than what the five-minute job has
    already sent, so D1 rightly holding more than this record is no fault.
    """
    described = [
        statement
        for table in ("atlantis_tournaments", "atlantis_zones")
        for statement in api_db.insert_statements(con, table, f"from {table} where {where}")
    ]
    held = run([
        *described,
        # Only readings held whole, so one that ever lands short is sent again.
        f"SELECT observed_at FROM atlantis_readings r WHERE {where} GROUP BY month, observed_at "
        "HAVING count(*) = (SELECT count(*) FROM atlantis_zones z WHERE z.month = r.month)",
    ])
    con.execute(
        f"create temp table unsent as from atlantis_readings where {where} "
        "and observed_at not in (select unnest(?::bigint[]))",
        [[row["observed_at"] for row in held]],
    )
    unsent = con.execute("select distinct observed_at from unsent order by 1").fetchall()
    times = [at for (at,) in unsent]
    for start in range(0, len(times), READINGS_PER_REQUEST):
        chunk = times[start : start + READINGS_PER_REQUEST]
        between = f"from unsent where observed_at between {chunk[0]} and {chunk[-1]}"
        run(list(api_db.insert_statements(con, "atlantis_readings", between)))
    log.info("api: sent %d Atlantis reading(s)", len(times))
    return len(times)


def _check_totals(con: duckdb.DuckDBPyConnection, run: Run) -> None:
    for table in ("zones", "events", "players", "leaderboards"):
        source = "raw_zones" if table == "zones" else table
        (here,) = con.execute(f"select count(*) from {source}").fetchone()
        (there,) = run([f"SELECT count(*) AS n FROM {table}"])
        if there["n"] != here:
            raise SystemExit(
                f"the API has {there['n']:,} {table} and the record has {here:,} - "
                "run the 'Rebuild the API database' workflow"
            )


def _connect() -> Run:
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID")
    token = os.environ.get("CLOUDFLARE_D1_TOKEN")
    if not account or not token:
        raise SystemExit("set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_D1_TOKEN")
    client = httpx.Client(
        base_url=D1_API.format(account=account),
        headers={"Authorization": f"Bearer {token}"},
        timeout=TIMEOUT,
    )
    found = _request(client, "GET", "", params={"name": DATABASE})
    ids = [database["uuid"] for database in found if database["name"] == DATABASE]
    if not ids:
        raise SystemExit(f"no D1 database named {DATABASE} - run the rebuild workflow first")

    def run(statements: list[str]) -> list[dict]:
        body = {"batch": [{"sql": statement} for statement in statements]}
        return _request(client, "POST", f"/{ids[0]}/query", json=body)[-1]["results"]

    return run


def _request(client: httpx.Client, method: str, path: str, **kwargs: object) -> list[dict]:
    """Retries, because everything sent here is safe to send twice."""
    for attempt in range(1, ATTEMPTS + 1):
        try:
            response = client.request(method, path, **kwargs)
            if response.status_code != 429 and response.status_code < 500:
                break
            problem = f"HTTP {response.status_code}"
        except httpx.TransportError as error:
            problem = repr(error)
        if attempt == ATTEMPTS:
            raise SystemExit(f"D1 did not answer after {ATTEMPTS} attempts: {problem}")
        log.warning("D1 %s, retrying", problem)
        time.sleep(2**attempt)
    payload = response.json()
    if not payload.get("success"):
        raise SystemExit(f"D1 refused the request: {payload.get('errors')}")
    return payload["result"]
