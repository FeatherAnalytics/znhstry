"""Collect the portal's seven top-level leaderboards every night: rank, player, faction and value.

Each row carries ten hidden numbers (`DataCol0`..`DataCol9`). One is the value the page
shows; the other nine are decoys computed from it, and an inline script picks which column
to show, differently on every load. Two independent methods find the real column:

- **The selector** (`selector_index`) reads the column index out of the page's script with
  a strict template, without running any JavaScript.
- **The decoy structure** (`structural_values`) needs no script: the real value and its
  offset copies differ from each other by a constant, and the multiplied decoys (`k*v`,
  `int32(k*v)`, `round(v*p)`) are built from the real value alone, so it is the one member
  of that family the multiples fit.

A board is stored only when both agree on every row. Otherwise it is skipped, and the run
fails once any board has gone `STALE_AFTER` without a reading: the portal errors often
enough that one bad night is normal, and a changed page still shows up within the week
instead of being stored wrong. Only these seven boards are
read; the country and region leaderboards are never fetched. See
`thoughts/shared/leaderboard-numbers-design.md` for how the decoys were worked out.
"""

from __future__ import annotations

import logging
import re
import time
from datetime import UTC, date, datetime, timedelta
from urllib.parse import unquote

import polars as pl
from bs4 import BeautifulSoup

from . import atomic, config, profiles

log = logging.getLogger(__name__)

BOARDS = {
    "world": "",
    "bot_kills": "/BotKills",
    "captures": "/Captures",
    "zone_leads": "/ZoneLeads",
    "harvest": "/Harvest",
    "recruit": "/Recruit",
    "ordnance": "/Ordnance",
}

ROOT = config.RAW / "leaderboards"
ENTRIES_PATH = ROOT / "entries.parquet"
WORLD_PATH = ROOT / "world.parquet"
ENTRIES_SCHEMA = {
    "board": pl.String,
    "date": pl.Date,
    "rank": pl.Int32,
    "player_name": pl.String,
    "faction": pl.String,
    "value": pl.Int64,
}
WORLD_SCHEMA = {"date": pl.Date, "total_zones": pl.Int64, "uncaptured_pct": pl.Float64}

STALE_AFTER = timedelta(days=7)
DATA_COLUMNS = 10
_INT32 = 2**32
_SELECTOR = re.compile(
    r"\$\('\.DataCol' \+ \(\(Math\.abs\(parseInt\('0x' \+ "
    r"(\w+)\.toLowerCase\(\)\.replace\((\w+), ''\)"
    r"\.substring\((\d+), (\d+)\)\) - (\w+)\) % 10\) \+ \((-?\d+)\)\)\)\.show\(\);"
)


class BoardUnreadable(Exception):
    """The page no longer matches what the identification relies on."""


def _number(text: str) -> int:
    return int(re.sub(r"\s", "", text))


def parse_rows(html: str) -> list[dict]:
    """Each player row: rank, name, faction (the row's class) and its ten hidden numbers."""
    rows = []
    for tr in BeautifulSoup(html, "html.parser").select("tr"):
        cells = {td["class"][0]: td.get_text(strip=True) for td in tr.select("td[class^=DataCol]")}
        if len(cells) != DATA_COLUMNS:
            continue
        link = tr.select_one(f'a[href^="{profiles.PROFILE_PATH.format(name="")}"]')
        rows.append({
            "rank": int(tr.find("td").get_text(strip=True)),
            "player_name": unquote(link["href"].rsplit("/", 1)[-1]),
            "faction": (tr.get("class") or [None])[0],
            "cols": [_number(cells[f"DataCol{i}"]) for i in range(DATA_COLUMNS)],
        })
    return rows


def _int32(x: int) -> int:
    x %= _INT32
    return x - _INT32 if x >= 2**31 else x


def _apply_step(h: int, step: str, var: str) -> int:
    if m := re.fullmatch(rf"{var}={var}([+\-*])(\d+)", step):
        n = int(m.group(2))
        return {"+": h + n, "-": h - n, "*": h * n}[m.group(1)]
    if m := re.fullmatch(rf"{var}=parseInt\({var}/(\d+)\)", step):
        return int(h / int(m.group(1)))
    raise BoardUnreadable(f"unrecognized selector step: {step}")


def selector_index(html: str) -> int:
    """The column the page's own script shows, read from the script's fixed template."""
    script = re.search(r"\$\(function \(\) \{\s*(var .*?\.show\(\);)", html, re.S)
    selector = _SELECTOR.search(script.group(1)) if script else None
    if selector is None:
        raise BoardUnreadable("selector script does not match the template")
    js = script.group(1)
    msg_var, re_var, start, end, h_var, offset = selector.groups()
    message = re.search(rf"var {msg_var} = '([^']*)'", js).group(1)
    char_class = re.search(rf"var {re_var} = /\[([^\]]*)\]/g", js).group(1)
    h = None
    for step in (s.strip() for s in js.split(";")):
        if m := re.fullmatch(rf"var {h_var} = (-?\d+)", step):
            h = int(m.group(1))
        elif step.startswith(h_var + "="):
            h = _apply_step(h, step, h_var)
    window = int(re.sub(f"[{char_class}]", "", message.lower())[int(start):int(end)], 16)
    index = abs(window - h) % 10 + int(offset)
    if not 0 <= index < DATA_COLUMNS:
        raise BoardUnreadable(f"selector points at DataCol{index}")
    return index


def _is_integer_multiple(v: list[int], col: list[int]) -> bool:
    pairs = list(zip(v, col, strict=True))
    return any(
        all(c == k * a for a, c in pairs) or all(c == _int32(k * a) for a, c in pairs)
        for k in range(2, 10)
    )


def _is_scaled(v: list[int], col: list[int]) -> bool:
    """`col` is `v` times one fixed fraction, rounded: the percent decoys."""
    pairs = [(a, c) for a, c in zip(v, col, strict=True) if a]
    base, scaled = max(pairs, default=(0, 0))
    if base < 100 or scaled <= 0 or col == v:
        return False
    ratio = scaled / base
    return all(abs(c - round(a * ratio)) <= 1 for a, c in pairs)


def _fits(v: list[int], col: list[int]) -> bool:
    return _is_integer_multiple(v, col) or _is_scaled(v, col)


def _descending(col: list[int]) -> bool:
    return all(x >= y for x, y in zip(col, col[1:], strict=False))


def _offset_family(cols: list[list[int]]) -> list[tuple[int, ...]]:
    """The largest set of distinct, rank-ordered columns that differ by a constant."""
    ordered = {tuple(c) for c in cols if min(c) >= 0 and _descending(c)}
    groups: list[list[tuple[int, ...]]] = []
    for col in sorted(ordered):
        home = next(
            (g for g in groups if len({b - a for a, b in zip(g[0], col, strict=True)}) == 1), None
        )
        if home is None:
            groups.append([col])
        else:
            home.append(col)
    return max(groups, key=len, default=[])


def structural_values(rows: list[dict]) -> list[int]:
    """The real column's values from how the decoys relate to it, without the script."""
    cols = [[r["cols"][i] for r in rows] for i in range(DATA_COLUMNS)]
    scores = {values: sum(_fits(list(values), c) for c in cols) for values in _offset_family(cols)}
    best = max(scores.values(), default=0)
    winners = [values for values, score in scores.items() if score == best]
    if best == 0 or len(winners) != 1:
        raise BoardUnreadable("no single column fits the decoy structure")
    return list(winners[0])


def read_board(html: str) -> list[dict]:
    """Rows with their real value, or BoardUnreadable when the two methods disagree."""
    rows = parse_rows(html)
    if not rows:
        raise BoardUnreadable("no player rows")
    index = selector_index(html)
    shown = [r["cols"][index] for r in rows]
    if structural_values(rows) != shown:
        raise BoardUnreadable(f"selector (DataCol{index}) and decoy structure disagree")
    if len({r["player_name"].lower() for r in rows}) != len(rows):
        raise BoardUnreadable("a player appears twice on one board")
    return [{**r, "value": v} for r, v in zip(rows, shown, strict=True)]


def read_world_totals(html: str) -> dict:
    """Total Zones and Uncaptured from the World page. Minutes Since Updated is left out."""
    text = re.sub(r"\s+", " ", BeautifulSoup(html, "html.parser").get_text(" "))
    zones = re.search(r"Total Zones ([\d\s]+?) Uncaptured", text)
    uncaptured = re.search(r"Uncaptured ([\d.]+)\s*%", text)
    if not zones or not uncaptured:
        raise BoardUnreadable("World page has no Total Zones / Uncaptured")
    return {"total_zones": _number(zones.group(1)), "uncaptured_pct": float(uncaptured.group(1))}


def _merge(path, schema: dict, key: list[str], rows: list[dict]) -> None:
    incoming = pl.DataFrame(rows, schema=schema)
    merged = pl.concat([pl.read_parquet(path), incoming]).unique(subset=key, keep="last").sort(key)
    atomic.write_parquet(merged, path)


def ensure_tables() -> None:
    """Empty files, so dbt's sources resolve before the first collection."""
    for path, schema in ((ENTRIES_PATH, ENTRIES_SCHEMA), (WORLD_PATH, WORLD_SCHEMA)):
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            atomic.write_parquet(pl.DataFrame(schema=schema), path)


def _collect_board(client, board: str, date) -> tuple[list[dict], dict | None]:
    time.sleep(config.PROFILE_INTERVAL)
    html = profiles._fetch_page(client, profiles.LEADERBOARD_PATH + BOARDS[board])
    if html is None:
        raise BoardUnreadable("every retry hit the error page")
    fields = ("rank", "player_name", "faction", "value")
    rows = read_board(html)
    entries = [{"board": board, "date": date, **{k: r[k] for k in fields}} for r in rows]
    world = {"date": date, **read_world_totals(html)} if board == "world" else None
    return entries, world


def _store_boards(client, boards: list[str], date) -> tuple[int, list[str]]:
    """Read and store each board; the rows stored and the boards that could not be read."""
    stored, skipped = 0, []
    for board in boards:
        try:
            entries, world = _collect_board(client, board, date)
        except BoardUnreadable as error:
            log.warning("leaderboards: %s skipped: %s", board, error)
            skipped.append(board)
            continue
        _merge(ENTRIES_PATH, ENTRIES_SCHEMA, ["board", "date", "player_name"], entries)
        if world:
            _merge(WORLD_PATH, WORLD_SCHEMA, ["date"], [world])
        stored += len(entries)
        log.info("leaderboards: %s, %d rows", board, len(entries))
    return stored, skipped


def _latest_readings() -> dict[str, date]:
    newest = pl.read_parquet(ENTRIES_PATH).group_by("board").agg(pl.col("date").max())
    return dict(newest.iter_rows())


def collect_leaderboards() -> tuple[int, list[str]]:
    """Read the boards not yet read today and store the ones whose two methods agree.

    Every board that fails is tried once more after the rest, again making
    `PROFILE_RETRIES` fetches: the portal can serve its error page for one board while the
    others load, and the pass at the end gives a passing fault time to clear. A board
    still unread is left for tomorrow. Returns the rows stored and the boards that have
    gone `STALE_AFTER` without a reading, which is what fails the run - after the caller
    has reported the rows, so a stale board never hides the readings that did land.
    """
    ensure_tables()
    today = datetime.now(UTC).date()
    read = _latest_readings()
    due = [board for board in BOARDS if read.get(board) != today]
    stored = 0
    if due:
        with profiles._client() as client:
            profiles.login(client)
            stored, skipped = _store_boards(client, due, today)
            if skipped:
                log.info("leaderboards: retrying %s at the end of the run", ", ".join(skipped))
                time.sleep(config.PROFILE_BACKOFF)
                stored += _store_boards(client, skipped, today)[0]
    latest = _latest_readings()
    stale = [b for b in BOARDS if b not in latest or today - latest[b] > STALE_AFTER]
    return stored, stale
