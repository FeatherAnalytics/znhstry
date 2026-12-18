"""CLI: ``uv run python -m znhstry <step>``."""

from __future__ import annotations

import argparse
import logging
import os
import sys

from . import (
    api_db,
    api_sync,
    atlantis,
    attribute,
    boundaries,
    config,
    depot,
    export,
    ingest,
    leaderboards,
    marts,
    portal,
    profiles,
    upload,
    wayback,
)


def main() -> int:
    args = _parser().parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-7s %(message)s",
        datefmt="%H:%M:%S",
    )
    # httpx logs every request at INFO, which drowns out progress.
    logging.getLogger("httpx").setLevel(logging.WARNING)

    _run_step(args)
    return 0


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="znhstry", description="Zone History pipeline.")
    parser.add_argument("step", choices=sorted(_DISPATCH), nargs="?", default="ingest")
    parser.add_argument(
        "--scope",
        choices=sorted(config.SCOPES),
        default=config.DEFAULT_SCOPE,
        help="Geographic slice to export (export step only).",
    )
    parser.add_argument(
        "--slots",
        help=(
            "Ingest step only. Comma-separated ring slots (days of the month) to read, "
            "e.g. '7' or '5,6,7'. Default is whichever days the history is missing, "
            "normally just the one that closed at midnight."
        ),
    )
    parser.add_argument(
        "--prefix",
        default="",
        help=(
            "Archive and restore steps only. Only the part of data/raw under this relative "
            "prefix, e.g. 'atlantis/'."
        ),
    )
    parser.add_argument(
        "--marts",
        action="store_true",
        help="Upload step only. Send dist/marts to the bucket under marts/ instead of the export.",
    )
    parser.add_argument(
        "--limit",
        type=int,
        help="Profiles step only. Players to fetch this run, overriding PROFILES_MAX_PER_RUN.",
    )
    parser.add_argument(
        "--new-only",
        action="store_true",
        help="Profiles step only. Fetch only players never fetched before, then stop.",
    )
    parser.add_argument(
        "--names",
        help="Profiles step only. Comma-separated player names to fetch now, instead of the queue.",
    )
    parser.add_argument(
        "--only",
        choices=sorted(config.LIVE_MARTS),
        help=(
            "Marts and upload --marts: only that set of between-nightlies marts. Export and "
            "upload without --marts: atlantis or players, that tree alone. Api-sync: atlantis."
        ),
    )
    return parser


def _run_ingest(args: argparse.Namespace) -> None:
    slots = [int(s) for s in args.slots.split(",")] if args.slots else None
    _emit(events=sum(ingest.ingest_daily(slots).values()))


# The export trees a job may rebuild and publish between nightlies.
EXPORT_TREES = {"atlantis": export.export_atlantis_only, "players": export.export_players_only}


def _run_upload(args: argparse.Namespace) -> None:
    if args.marts and args.only:
        upload.upload_live_marts(args.only)
    elif args.only in EXPORT_TREES:
        upload.upload_tree(args.only)
    elif args.only:
        # Falling through to upload_all would publish and sweep the whole export.
        raise SystemExit(f"upload --only {args.only} needs --marts")
    else:
        (upload.upload_marts if args.marts else upload.upload_all)()


def _run_export(args: argparse.Namespace) -> None:
    if args.only in EXPORT_TREES:
        EXPORT_TREES[args.only](args.scope)
    elif args.only:
        raise SystemExit(f"export has no --only {args.only}; it rebuilds {', '.join(EXPORT_TREES)}")
    else:
        export.export_all(args.scope)


def _run_api_sync(args: argparse.Namespace) -> None:
    if args.only == "atlantis":
        api_sync.sync_atlantis()
    elif args.only:
        raise SystemExit(f"api-sync has no --only {args.only}; it sends atlantis or everything")
    else:
        api_sync.sync_api_db()


def _run_wayback() -> None:
    missing = wayback.ingest_wayback()
    _emit(missing=missing)
    if missing:
        raise SystemExit(1)


def _run_leaderboards() -> None:
    rows, stale = leaderboards.collect_leaderboards()
    _emit(rows=rows)
    if stale:
        days = leaderboards.STALE_AFTER.days
        raise SystemExit(f"leaderboards unread for {days} days: {', '.join(stale)}")


_DISPATCH = {
    "export": _run_export,
    "ingest": _run_ingest,
    "battlestats": lambda _: _emit(reports=portal.scrape_battlestats()),
    "atlantis": lambda _: _emit(rows=atlantis.scrape_atlantis()),
    "profiles": lambda a: _emit(profiles=profiles.scrape_profiles(
        limit=a.limit, names=a.names, new_only=a.new_only
    )),
    "seed-names": lambda _: _emit(names=profiles.seed_names()),
    "exchange": lambda _: _emit(rate=depot.scrape_exchange_rate()),
    "leaderboards": lambda _: _run_leaderboards(),
    "wayback": lambda _: _run_wayback(),
    "attribute": lambda _: attribute.attribute_factions(),
    "upload": _run_upload,
    "archive": lambda a: upload.archive_raw(prefix=a.prefix),
    "restore": lambda a: upload.restore_raw(prefix=a.prefix),
    "boundaries": lambda _: boundaries.export_boundaries(),
    "api-db": lambda _: api_db.export_api_db(),
    "api-sync": _run_api_sync,
    "marts": lambda a: (
        marts.export_live_marts(a.only) if a.only else marts.export_marts()
    ),
}


def _run_step(args: argparse.Namespace) -> None:
    _DISPATCH[args.step](args)


def _emit(**values: object) -> None:
    """Write `key=value` lines to $GITHUB_OUTPUT when running under Actions."""
    path = os.environ.get("GITHUB_OUTPUT")
    if not path:
        return
    with open(path, "a", encoding="utf-8") as handle:
        for key, value in values.items():
            handle.write(f"{key}={value}\n")


if __name__ == "__main__":
    sys.exit(main())
