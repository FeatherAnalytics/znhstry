"""Paths, API coordinates, and extraction tuning."""

from __future__ import annotations

import os
from dataclasses import dataclass
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / "data"
RAW = DATA / "raw"


def _load_root_env() -> None:
    """Read the repo-root `.env` into the environment, without overriding it.

    The same file `next.config.ts` reads, so credentials and the data origin are
    configured in exactly one place. Parsed by hand rather than with a
    dependency: it is a dozen `KEY=value` lines and the alternative is pulling
    python-dotenv in for them.

    Anything already set wins, so CI - which passes these as workflow secrets and
    writes no file - is unaffected.
    """
    path = ROOT / ".env"
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip().removeprefix("export ").strip()
        value = value.strip().strip("'\"")
        os.environ.setdefault(key, value)


_load_root_env()

# --- Ingest: QONQR's published Dropbox drop -------------------------------
#
# The live source. QONQR writes 31 rotating daily CSVs plus two lookups to a public
# shared folder; this is the same drop the SQL mirror is itself built from, so reading
# it directly costs nobody anything and depends on nobody's server staying up.

LANDING = DATA / "landing"

DROPBOX_LINKS = Path(__file__).with_name("dropbox_links.txt")

# Dropbox serves an HTML interstitial to anything it does not recognise as a downloader
# and there is no Last-Modified on the response, so `?dl=1` is how a file is asked for
# rather than a page about a file. Freshness therefore comes from the dates inside the
# CSV, never from a header.
DROPBOX_DOWNLOAD_PARAM = "dl=1"

# QONQR's Dropbox, not a research box: these can be friendlier than the API limits.
# Still modest - a nightly asks for three files.
DROPBOX_WORKERS = 4
DROPBOX_TIMEOUT = 120.0

# Slot NN of dailyzoneupdates-NN.csv is the day of the month, overwritten in place.
# The ring is the hard limit on how long a gap can be before it is unrecoverable.
RING_SLOTS = 31

# --- Battle reports: QONQR's live portal -----------------------------------
#
# This is the game's own web server rendering one HTML page per report, not a bulk
# endpoint, and reading it is tolerated rather than invited. A normal day is ten pages.
# Do not add concurrency and do not lower the interval.

PORTAL_TIMEOUT = 60.0
PORTAL_MIN_INTERVAL = 2.0

# Ceiling on a catch-up, so an outage resumes over several runs instead of becoming a
# crawl of thousands of pages in one. Four days' worth.
PORTAL_MAX_PER_RUN = 40

# Player profiles: login-only pages, one per player, ~19,400 names known. player-refresh.yml
# runs four batches a day, so ~700 a day refreshes everyone about every 28 days. A batch is
# about 30 minutes.
PROFILE_INTERVAL = 10.0
PROFILE_RETRIES = 3
PROFILES_MAX_PER_RUN = 175
PROFILE_FLUSH_EVERY = 25
PROFILE_BACKOFF = 60.0
# A changed status is re-checked a week on; the portal's own steps are 2 weeks, 1 month
# and 3 months without a launch, so a week catches each step soon after it lands.
PROFILE_RECHECK_DAYS = 7

BACKFILL_INTERVAL = 10.0
BACKFILL_BUDGET = 5 * 3600

# Identify ourselves. QONQR's Dropbox is public, but a request with a name on it
# is the least we can do for someone publishing data for free.
USER_AGENT = "znhstry/0.1 (personal analytics project; github.com/FeatherAnalytics/znhstry)"

# Rows before this are the 2010-01-01 backfill sentinel: 1,449,170 of them, of
# which only 29 carry any bots. Everything else is genuinely zero, so pre-first-
# event state is treated as zero.
SENTINEL_CUTOFF = date(2012, 1, 1)

# --- Export ---------------------------------------------------------------

DUCKDB_PATH = DATA / "znhstry.duckdb"

# The export is served from object storage, not from the site bundle, because
# it needs response headers the site's host cannot set: `Content-Encoding: br`
# (18% smaller than gzip, and the browser decompresses it, so the client needs
# no decoding code at all) and a `Cache-Control` that makes every shard
# revalidate against its ETag rather than be trusted blind - see `upload.py`.
# It also keeps 105 MB of nightly-rewritten binaries out of the site build
# entirely.
WEB_DATA = ROOT / "dist" / "data"

# The marts as Parquet, one file per table - the shape for anything that reads the
# warehouse from outside the map. Uploaded under `marts/`, apart from the export.
MARTS_OUT = ROOT / "dist" / "marts"

# Marts a job publishes between nightlies: the Atlantis job and the player-refresh
# batches. Each set has its own directory: a partial set inside MARTS_OUT would reach
# `upload_marts`, which treats that directory as the complete list of tables and sweeps the rest.
LIVE_MARTS = {
    "atlantis": (
        "stg_atlantis_zones",
        "stg_atlantis_leaderboard",
        "fct_atlantis_zone_interval",
        "fct_atlantis_player_interval",
        "fct_atlantis_faction_hourly",
    ),
    "players": ("fct_player_profile", "dim_player"),
    "leaderboards": ("fct_leaderboard_entry", "fct_world_totals"),
}
LIVE_ENTRIES = "_entries.json"


def live_marts_out(live: str) -> Path:
    return ROOT / "dist" / f"marts-{live}"

# Written by `dbt build`. `marts` reads the model and column descriptions out of it so
# the published dictionary is dbt's own text rather than a second copy that can drift.
DBT_MANIFEST = ROOT / "transform" / "target" / "manifest.json"

EARTH_RADIUS_KM = 6371.0088

# --- The bucket's public URL --------------------------------------------------
#
# Where `restore` reads the raw layer from when it has no R2 key: a fresh clone or a
# pull-request runner. A different thing from R2_ENDPOINT, which is the credentialed
# write API. Hardcoded rather than required so that a clone needs no configuration;
# `.env` or the environment still wins.

PUBLIC_DATA_ORIGIN = (
    os.environ.get("NEXT_PUBLIC_DATA_ORIGIN")
    or os.environ.get("NEXT_PUBLIC_R2_URL")
    or "https://data.znhstry.com"
)


@dataclass(frozen=True)
class Scope:
    """A geographic slice to export.

    The radius fields are kept because `_create_scope` still implements the
    haversine filter, but nothing sets them: the site is global and a partial
    export was only ever a way to iterate faster before the format was settled.
    """

    name: str
    label: str
    lat: float | None = None
    lon: float | None = None
    radius_km: float | None = None
    # 1,087,353 zones have never recorded a single bot in fourteen years. They
    # carry no history, but they are real places on the map and the viewer draws
    # them as faint grey dots so the world is whole rather than only showing
    # where the fighting was. They ride in the lowest-priority geometry tiles
    # and never appear in the display stream.
    active_only: bool = False


SCOPES = {"global": Scope(name="global", label="Global")}

DEFAULT_SCOPE = "global"

# Day numbers in the packed event stream count from here, so they fit a uint16
# (max 65,535 days ~ 179 years of headroom).
#
# 2010, not 2012: the 29 nonzero backfill sentinel rows are dated 2010-01-01,
# and any epoch after them makes their day offset negative. Under a uint16 that
# underflows into a plausible-looking future date instead of failing.
DAY_EPOCH = date(2010, 1, 1)

# QONQR released on 2012-07-30. Everything before it is pre-release testing: 11
# scattered events between 2012-05-19 and 2012-07-29, plus the 29 backfill
# sentinel rows dated 2010-01-01. The export drops all of it, so "All time"
# means the life of the game rather than the life of the table.
#
# Cheap to do: 40 events across 40 zones, only 7 of which have no later event
# and therefore stop counting as ever-played.
RECORD_START = date(2012, 7, 30)

# How far a nanomissile reaches, which is the outer bound on "who could have
# fought over this zone" and therefore on how far a fight can spread.
#
# The range was increased mid-record and the cutover has to be respected, or the
# early years get a radius the players did not have and any distance-binned
# statistic fills its outer bins with unrelated activity.
#
# The changelog agrees with the date independently: first sightings step from
# ~22k a month through April 2017 to ~34k from May and hold, which is what a
# range increase looks like from the outside. That match is strong enough to
# make this a constant rather than a guess.
#
# Miles, because that is the unit the game itself talks in. `NEAR_ME_KM` in
# `web/app/page.tsx` is the same 1,000-mile figure - the viewer's "near me" ring
# and "how far did the fight spread" are the same circle.
MISSILE_RANGE_INCREASED = date(2017, 4, 26)
MISSILE_RANGE_KM_BEFORE = 643.7376  # 400 miles
MISSILE_RANGE_KM_AFTER = 1609.344  # 1,000 miles

# Thirty miles: the scale at which a group of zones is one neighborhood fight
# rather than a region's population showing through.
#
# One constant with two jobs, deliberately. It is the link cutoff for clustering
# a day's Most Active Zones by distance, and it is the margin a cluster is framed
# at on a map - so the circle the statistic describes and the circle the reader
# sees are the same circle. It is also the "zones within thirty miles" radius the
# neighborhood questions ask about.
#
# Chosen against the record rather than for roundness: the tightest known cluster
# is five zones inside 11 km, the widest single-neighborhood one about 19 km end
# to end, and the California days that should *not* collapse into one place are
# 160 km apart at their closest. 48 km sits clear of both edges.
NEIGHBORHOOD_KM = 48.28032  # 30 miles


def missile_range_km(on: date) -> float:
    """The nanomissile range in force on `on`."""
    return MISSILE_RANGE_KM_AFTER if on >= MISSILE_RANGE_INCREASED else MISSILE_RANGE_KM_BEFORE
