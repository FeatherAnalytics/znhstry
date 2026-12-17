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

# Past a ring's worth of days something is wrong that a top-up should not paper over.
MAX_DAYS = 31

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
    if len(days) > MAX_DAYS:
        raise SystemExit(f"{len(days)} days differ - run the 'Rebuild the API database' workflow")

    (top,) = run(["SELECT max(zone_id) AS id FROM zones"])
    new_zones = api_db.zones_query(f"z.ZoneId > {top['id']}")
    if added := list(api_db.insert_statements(con, "zones", new_zones)):
        run(added)
    for day in days:
        run(_day_statements(con, day))
        log.info("api: sent %s", day)

    _check_totals(con, run)
    log.info("api: %d day(s) sent, database is through %s", len(days), newest)
    return days


def _day_statements(con: duckdb.DuckDBPyConnection, day: str) -> list[str]:
    """One day's events, the zones they touched and its snapshot, which goes last because the
    API treats a day as ready once that row exists."""
    on_day = f"ts >= date '{day}' and ts < date '{day}' + 1"
    touched = f"z.ZoneId in (select zone_id from events where {on_day})"
    return [
        *api_db.insert_statements(con, "events", api_db.events_query(on_day)),
        *api_db.insert_statements(con, "zones", api_db.zones_query(touched)),
        *api_db.insert_statements(con, "snapshots", api_db.snapshots_query(on_day)),
    ]


def _check_totals(con: duckdb.DuckDBPyConnection, run: Run) -> None:
    for table, source in (("zones", "raw_zones"), ("events", "events")):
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
