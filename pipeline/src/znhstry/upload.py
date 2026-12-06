"""Push the export to Cloudflare R2 with the headers it depends on.

boto3 rather than the AWS CLI, matching how the other projects in this account
talk to R2: `uv` already provides the Python, so there is nothing to install on
a developer's machine and nothing to special-case on Windows.

Two headers do all the work, and neither can be set by a static site host,
which is why the payloads live here rather than in the site bundle:

    Content-Encoding: br    Everything is stored brotli-compressed and the
                            browser unwraps it, so the client carries no
                            decoding code at all.
    Cache-Control           One rule: revalidate. Shard names are stable and a
                            nightly run rewrites them, so a browser must ask
                            before reusing - see `_cache_control`.

Upload order is deliberate: shards first, manifests last, and only then the
orphan sweep. Until the manifest lands, clients are still reading the previous
one, and every file it names is still in place - including the keys the sweep
is about to remove, which is why it goes after the manifest rather than before.

Set ZNHSTRY_UPLOAD_FORCE=1 to re-send every object regardless of its ETag. Only
needed to restamp headers on objects whose bytes have not changed, since the
content check would otherwise skip them and leave the old Cache-Control behind.
"""

from __future__ import annotations

import json
import logging
import os
from concurrent.futures import ThreadPoolExecutor
from hashlib import md5
from pathlib import Path

import httpx

from . import config

log = logging.getLogger(__name__)

# One rule for everything, and it is deliberately the boring one.
#
# `immutable` promises a browser the bytes at a URL will never change and licenses it
# to skip revalidation for a year - not even a hard reload overrides it. The promise
# was false. Roughly 24,000 zones a year are played for the first time and `zone_ids`
# grows whenever a zone appears, so the files marked immutable did change, while
# `meta.json` refreshed every minute. Readers paired a fresh manifest with year-old
# shards, the row counts disagreed, and whole regions of the map silently vanished.
#
# The fix is not to work out which files are *really* immutable. That is a judgement
# call made once and then quietly invalidated by the next change - it is exactly the
# judgement that failed here. `no-cache` does not mean "do not cache": it means "ask
# before reusing". The browser keeps the body and revalidates against the ETag, so an
# unchanged shard costs a header exchange and a 304 with no body at all.
#
# R2 returns the MD5 as the ETag for every object, so this works by itself and needs
# nothing in the manifest to support it.
REVALIDATE = "public, no-cache"

# The raw layer's home in the same bucket. It is not part of the export and no
# browser ever asks for it, but it shares the bucket because a second one would
# mean a second set of credentials for no benefit - the data is QONQR's public
# record either way, and having it fetchable is what lets anyone clone this repo
# and rebuild the whole warehouse without a single upstream request.
#
# Load-bearing: `upload_all` deletes every key the export does not name, so
# without fencing this prefix off, publishing the site would wipe the archive.
ARCHIVE_PREFIX = "raw/"
ARCHIVE = "no-store"

# Every key under `raw/` with its MD5, written last by every archive run. A public
# bucket cannot be listed, so this is how a reader with no credentials - a fresh clone,
# a pull-request runner - learns what to fetch and how to check it arrived whole.
MANIFEST_KEY = ARCHIVE_PREFIX + "_manifest.json"

# Each written only by its own job: the Atlantis job, the player-refresh batches and the
# weekly leaderboards.
# Any other checkout holds a stale copy, so a full archive neither uploads nor sweeps these
# subtrees; only a run scoped to one may write it.
OWNED_PREFIXES = ("atlantis/", "players/", "leaderboards/")

# The marts as Parquet, written by `upload_marts` and, for the live tables,
# `upload_live_marts`. Fenced from the export's sweep
# for the same reason as `raw/`: it lives in this bucket and the export does not name it.
MARTS_PREFIX = "marts/"
MARTS_MANIFEST_KEY = MARTS_PREFIX + "_meta.json"

# A conflict means the nightly wrote the manifest between our read and our write, and it
# writes once per run, so a second conflict in a row is not expected. Three is a margin.
MANIFEST_WRITE_ATTEMPTS = 3


def _cache_control(key: str) -> str:
    """How long this object may be trusted without asking again: never, without asking.

    Deliberately one answer for every object. Deciding per tree means deciding which
    files really never change, and that judgement is what broke the map - see the note
    on REVALIDATE. The raw archive is the one exception: no browser fetches it.
    """
    if key.startswith(ARCHIVE_PREFIX):
        return ARCHIVE
    return REVALIDATE


# A full export is ~1,850 small objects. Serial puts would take many minutes of
# almost pure round-trip; R2 is happy with this much concurrency.
WORKERS = 16

# For the credential-free restore. The largest raw file is a year of the changelog.
PUBLIC_TIMEOUT = 120.0


def _credentials() -> tuple[str | None, str | None, str | None]:
    """Endpoint, access key and secret, from whichever env var names are set."""
    account = os.environ.get("R2_ACCOUNT_ID")
    endpoint = os.environ.get("R2_ENDPOINT") or (
        f"https://{account}.r2.cloudflarestorage.com" if account else None
    )
    access_key = os.environ.get("R2_ACCESS_KEY_ID") or os.environ.get("AWS_ACCESS_KEY_ID")
    secret_key = os.environ.get("R2_SECRET_ACCESS_KEY") or os.environ.get("AWS_SECRET_ACCESS_KEY")
    return endpoint, access_key, secret_key


def _client():
    """An S3 client pointed at R2."""
    endpoint, access_key, secret_key = _credentials()
    if not (endpoint and access_key and secret_key):
        raise SystemExit(
            "R2 credentials not set. Need R2_ACCOUNT_ID (or R2_ENDPOINT), "
            "R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. See .env.example."
        )

    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
        # botocore pools 10 connections by default and we run 16 threads, so the
        # surplus six spend the run opening a socket, being discarded on return,
        # and opening another. Matching the pool to the workers is the whole fix.
        config=Config(max_pool_connections=WORKERS),
    )


def _content_type(path: Path) -> str:
    # "a.json.br" is a brotli stream over JSON, so the type is the inner one;
    # the encoding header carries the rest.
    inner = path.name[:-3] if path.suffix == ".br" else path.name
    if inner.endswith(".json"):
        return "application/json"
    if inner.endswith(".parquet"):
        return "application/vnd.apache.parquet"
    return "application/octet-stream"


def _put(s3, bucket: str, path: Path, key: str) -> int:
    body = path.read_bytes()
    extra = {}
    if path.suffix == ".br":
        extra["ContentEncoding"] = "br"
    s3.put_object(
        Bucket=bucket,
        Key=key,
        Body=body,
        ContentType=_content_type(path),
        CacheControl=_cache_control(key),
        **extra,
    )
    return len(body)


def _existing(s3, bucket: str, prefix: str = "") -> dict[str, str]:
    """Every key in the bucket, or under `prefix`, mapped to its ETag with the quotes stripped.

    For an object written by a single `put_object` - which is all of them, the
    largest shard being a few MB - R2's ETag is the MD5 of the body in hex. That
    makes it a free content check: the listing is one request per 1,000 objects
    and we were already paying for it to find orphans.
    """
    found: dict[str, str] = {}
    token = None
    while True:
        kwargs = {"Bucket": bucket, "MaxKeys": 1000}
        if prefix:
            kwargs["Prefix"] = prefix
        if token:
            kwargs["ContinuationToken"] = token
        page = s3.list_objects_v2(**kwargs)
        for item in page.get("Contents", []):
            found[item["Key"]] = item.get("ETag", "").strip('"')
        if not page.get("IsTruncated"):
            return found
        token = page.get("NextContinuationToken")


def _bucket(name: str | None = None) -> str:
    name = name or os.environ.get("R2_BUCKET") or os.environ.get("R2_BUCKET_NAME")
    if not name:
        raise SystemExit("Set R2_BUCKET (or R2_BUCKET_NAME).")
    return name


def _sub_prefix(prefix: str) -> str:
    """A path under both `data/raw` and `raw/`: no leading slash, trailing slash if non-empty."""
    prefix = prefix.strip("/")
    return f"{prefix}/" if prefix else ""


def _owned_elsewhere(relative: str, prefix: str) -> bool:
    """Whether a full run must leave this `data/raw`-relative path to the job that owns it."""
    return not prefix and relative.startswith(OWNED_PREFIXES)


def _archive_files(root: Path, prefix: str) -> list[Path]:
    """What a run scoped to `prefix` may archive: no temp files, no owned subtree, and
    never a manifest that a restore happened to leave on disk."""
    files = []
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(config.RAW).as_posix()
        if not path.is_file() or path.suffix == ".tmp" or _owned_elsewhere(relative, prefix):
            continue
        if ARCHIVE_PREFIX + relative != MANIFEST_KEY:
            files.append(path)
    return files


def _changed(files: list[Path], remote: dict[str, str], key_of: dict[Path, str]) -> list[Path]:
    """The files whose bytes differ from the object already in the bucket.

    R2's ETag for a single put is the MD5 of the body, so this is a content check with no
    extra request. ZNHSTRY_UPLOAD_FORCE=1 returns everything, to restamp headers.
    """
    if os.environ.get("ZNHSTRY_UPLOAD_FORCE") == "1":
        return list(files)
    return [p for p in files if remote.get(key_of[p]) != md5(p.read_bytes()).hexdigest()]


def _delete_keys(s3, bucket: str, keys: set[str]) -> None:
    batch = sorted(keys)
    for i in range(0, len(batch), 1000):
        s3.delete_objects(
            Bucket=bucket, Delete={"Objects": [{"Key": k} for k in batch[i : i + 1000]]}
        )


def archive_raw(bucket: str | None = None, prefix: str = "") -> None:
    """Push `data/raw` to the bucket under `raw/`.

    This is the durable copy. Once the nightly reads Dropbox instead of the SQL
    mirror, the ring only reaches back 31 days, so everything before that exists
    solely because we kept it - an Actions cache is evictable and a laptop is a
    laptop. The ETag skip means a nightly archive sends the year partition that
    changed and the ~200 MB that did not stays put.

    `prefix` scopes the run to one subtree, e.g. `atlantis/`, so the hourly scrape
    can archive its few small files without hashing the other 278 MB every hour. A full
    archive leaves the hourly subtree alone, because the copy it holds is older than what
    the hourly job has already pushed.
    """
    bucket = _bucket(bucket)
    prefix = _sub_prefix(prefix)
    root = config.RAW / prefix
    if not root.exists():
        raise SystemExit(f"{root} does not exist - nothing to archive.")

    s3 = _client()
    files = _archive_files(root, prefix)
    key_of = {p: ARCHIVE_PREFIX + p.relative_to(config.RAW).as_posix() for p in files}
    remote = _existing(s3, bucket, ARCHIVE_PREFIX + prefix)
    pending = _changed(files, remote, key_of)

    log.info(
        "archiving %s of %s files (%s MB)",
        f"{len(pending):,}",
        f"{len(files):,}",
        f"{sum(p.stat().st_size for p in pending) / 1e6:.1f}",
    )

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        list(pool.map(lambda p: _put(s3, bucket, p, key_of[p]), pending))

    # Only within the archive's own prefix, so this can never touch the export.
    stale = {k for k in remote if k.startswith(ARCHIVE_PREFIX + prefix)} - set(key_of.values())
    stale = {k for k in stale if not _owned_elsewhere(k[len(ARCHIVE_PREFIX) :], prefix)}
    stale.discard(MANIFEST_KEY)
    if stale:
        log.info("removing %s stale archive objects", f"{len(stale):,}")
        _delete_keys(s3, bucket, stale)

    _write_archive_manifest(s3, bucket)
    log.info("archive complete: %s files under %s", f"{len(files):,}", ARCHIVE_PREFIX + prefix)


def _write_archive_manifest(s3, bucket: str) -> None:
    """List `raw/` after the run and publish what is there, MD5 per key.

    From a fresh listing rather than from this run's files: a prefixed run knows only its
    own subtree, and the hourly job and the nightly both write here. Either one leaves a
    complete manifest behind, and a stale one is corrected by whichever runs next.
    """
    listing = _existing(s3, bucket, ARCHIVE_PREFIX)
    files = {
        key[len(ARCHIVE_PREFIX) :]: etag
        for key, etag in sorted(listing.items())
        if key != MANIFEST_KEY
    }
    s3.put_object(
        Bucket=bucket,
        Key=MANIFEST_KEY,
        Body=json.dumps({"files": files}, indent=1).encode(),
        ContentType="application/json",
        CacheControl=_cache_control(MANIFEST_KEY),
    )


def _restore_public(prefix: str, client: httpx.Client | None = None) -> None:
    """Pull `raw/` down over plain HTTP from the public bucket, with no credentials.

    The manifest says what exists and what each file's MD5 is, and every download is
    checked against it before it is kept. A truncated body would otherwise sit on disk as
    a Parquet file that decodes into plausible numbers for however many rows arrived.
    """
    base = config.PUBLIC_DATA_ORIGIN.rstrip("/") + "/"
    client = client or httpx.Client(
        timeout=PUBLIC_TIMEOUT, headers={"User-Agent": config.USER_AGENT}, follow_redirects=True
    )
    response = client.get(base + MANIFEST_KEY)
    if response.status_code == 404 and prefix:
        log.info("no %s at %s yet", MANIFEST_KEY, base)
        return
    if response.status_code != 200:
        raise SystemExit(f"{base}{MANIFEST_KEY} returned {response.status_code}")
    files = {k: v for k, v in response.json()["files"].items() if k.startswith(prefix)}
    if not files and not prefix:
        raise SystemExit(f"{base}{MANIFEST_KEY} names no files - has `archive` run?")

    log.info("restoring %s files from %s, no credentials", f"{len(files):,}", base)

    def one(item: tuple[str, str]) -> int:
        relative, expected = item
        body = client.get(base + ARCHIVE_PREFIX + relative).raise_for_status().content
        if md5(body).hexdigest() != expected:
            raise SystemExit(f"{relative}: body does not match the manifest's MD5 - truncated?")
        dest = config.RAW / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".tmp")
        tmp.write_bytes(body)
        tmp.replace(dest)
        return len(body)

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        total = sum(pool.map(one, files.items()))
    log.info("restore complete: %s files, %s MB", f"{len(files):,}", f"{total / 1e6:.1f}")


def restore_raw(bucket: str | None = None, prefix: str = "") -> None:
    """Pull `raw/` back down into `data/raw`.

    The first step on a fresh clone or a cold CI runner. The ring cannot seed a
    history it does not hold, so `ingest` refuses to run without this.

    `prefix` scopes the run to one subtree, e.g. `atlantis/`, so the hourly scrape
    pulls its few small files rather than the whole 278 MB. An empty subtree is
    normal there - the first run has nothing to restore yet - so only the full
    restore treats an empty archive as an error.
    """
    prefix = _sub_prefix(prefix)
    if not all(_credentials()):
        # A fresh clone or a pull-request runner: the archive is public, so the manifest
        # and plain GETs are enough. Only writing needs a key.
        _restore_public(prefix)
        return

    bucket = _bucket(bucket)
    s3 = _client()
    scope = ARCHIVE_PREFIX + prefix
    keys = [k for k in _existing(s3, bucket, scope) if k.startswith(scope) and k != MANIFEST_KEY]
    if not keys and prefix:
        log.info("nothing under %s in %s yet", scope, bucket)
        return
    if not keys:
        raise SystemExit(f"nothing under {ARCHIVE_PREFIX} in {bucket} - has `archive` run?")

    log.info("restoring %s files from %s", f"{len(keys):,}", bucket)

    def one(key: str) -> int:
        dest = config.RAW / key[len(ARCHIVE_PREFIX) :]
        dest.parent.mkdir(parents=True, exist_ok=True)
        body = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
        tmp = dest.with_name(dest.name + ".tmp")
        tmp.write_bytes(body)
        tmp.replace(dest)
        return len(body)

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        total = sum(pool.map(one, keys))

    log.info("restore complete: %s files, %s MB", f"{len(keys):,}", f"{total / 1e6:.1f}")


def _refuse_a_half_written_export(
    source: Path, files: list[Path], manifest_name: str = "meta.json"
) -> None:
    """Stop if any shard is newer than the manifest that has to describe it.

    `export_all` writes `meta.json` last, so the manifest being the newest file in
    its own tree is what "the export finished" looks like on disk. An export killed
    part way leaves fresh shards under a manifest from the previous run - and the
    upload would then take that stale manifest as the list of live keys and delete
    every object the new run had not got round to writing yet.

    Cheap, and it fails before anything is sent.
    """
    manifests = [p for p in files if p.name == manifest_name]
    if not manifests:
        raise SystemExit(f"no {manifest_name} under {source} - a run has not finished here.")

    for manifest in manifests:
        tree = manifest.parent
        stamp = manifest.stat().st_mtime_ns
        newer = [p for p in files if p.is_relative_to(tree) and p.stat().st_mtime_ns > stamp]
        if newer:
            raise SystemExit(
                f"{len(newer):,} file(s) under {tree} are newer than its {manifest_name} "
                f"(e.g. {newer[0].relative_to(tree)}). The run did not finish, so the "
                f"manifest does not name everything on disk - re-run it before uploading."
            )


def upload_marts(source: Path | None = None, bucket: str | None = None) -> None:
    """Push `dist/marts` to the bucket under `marts/`.

    Same rules as the export - ETag skip, manifest last, then a sweep - but scoped to
    its own prefix in both directions: this never lists or deletes outside `marts/`,
    and `upload_all` never touches it. The tables are a few hundred MB, and a night on
    which the warehouse did not change sends only the manifest.
    """
    source = source or config.MARTS_OUT
    bucket = _bucket(bucket)
    if not source.exists():
        raise SystemExit(f"{source} does not exist - run `znhstry marts` first.")

    files = sorted(p for p in source.iterdir() if p.is_file() and p.suffix != ".tmp")
    _refuse_a_half_written_export(source, files, manifest_name="_meta.json")
    manifest = source / "_meta.json"
    tables = [p for p in files if p != manifest]
    key_of = {p: MARTS_PREFIX + p.name for p in files}

    s3 = _client()
    remote = _existing(s3, bucket, MARTS_PREFIX)
    pending = _changed(tables, remote, key_of)
    log.info(
        "uploading %s of %s tables (%s MB) to %s",
        f"{len(pending):,}",
        f"{len(tables):,}",
        f"{sum(p.stat().st_size for p in pending) / 1e6:.1f}",
        MARTS_PREFIX,
    )

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        list(pool.map(lambda p: _put(s3, bucket, p, key_of[p]), pending))
    _put(s3, bucket, manifest, key_of[manifest])
    # Only within `marts/`: `remote` was listed under that prefix alone.
    _delete_keys(s3, bucket, set(remote) - set(key_of.values()))


def _read_marts_manifest(s3, bucket: str, names: tuple[str, ...]) -> tuple[dict, str]:
    """The published manifest and its ETag, refusing one this run could not patch whole.

    The bucket copy is the only record of the marts the Atlantis warehouse does not
    hold. Treating a missing or broken one as empty would publish a manifest naming only
    the live tables, and the console and MCP server would lose all the others.
    """
    reply = s3.get_object(Bucket=bucket, Key=MARTS_MANIFEST_KEY)
    manifest = json.loads(reply["Body"].read())
    tables = manifest.get("tables") if isinstance(manifest, dict) else None
    if not isinstance(tables, dict):
        raise SystemExit(f"{MARTS_MANIFEST_KEY} has no tables object - refusing to patch it.")
    missing = sorted(set(names) - set(tables))
    if missing:
        raise SystemExit(f"{MARTS_MANIFEST_KEY} does not name {missing} - refusing to patch it.")
    return manifest, reply["ETag"]


def _patch_marts_manifest(s3, bucket: str, entries: dict[str, dict]) -> bool:
    """Replace `entries` in the published manifest. True if a write was needed.

    Conditional on the ETag so a nightly landing between the read and the write is re-read
    rather than reverted: its entries for the other marts would otherwise be lost.
    """
    from botocore.exceptions import ClientError

    for _ in range(MANIFEST_WRITE_ATTEMPTS):
        manifest, etag = _read_marts_manifest(s3, bucket, tuple(entries))
        patched = {**manifest, "tables": {**manifest["tables"], **entries}}
        if patched == manifest:
            return False
        try:
            s3.put_object(
                Bucket=bucket,
                Key=MARTS_MANIFEST_KEY,
                Body=(json.dumps(patched, indent=2) + "\n").encode("utf-8"),
                ContentType="application/json",
                CacheControl=_cache_control(MARTS_MANIFEST_KEY),
                IfMatch=etag,
            )
            return True
        except ClientError as error:
            if error.response["ResponseMetadata"]["HTTPStatusCode"] != 412:
                raise
    raise SystemExit(
        f"{MARTS_MANIFEST_KEY} changed under all {MANIFEST_WRITE_ATTEMPTS} write attempts."
    )


def upload_live_marts(live: str, source: Path | None = None, bucket: str | None = None) -> None:
    """Push one between-nightlies set of marts and patch only its entries into the manifest.

    Never sweeps: this run holds a few of the marts, so `upload_marts` would delete the rest.
    The manifest is checked before the first write, so a broken one sends nothing at all,
    and is patched even when no file changed, which repairs entries a nightly overwrote.
    """
    names = config.LIVE_MARTS[live]
    source = source or config.live_marts_out(live)
    bucket = _bucket(bucket)
    entries_file = source / config.LIVE_ENTRIES
    tables = [source / f"{name}.parquet" for name in names]
    absent = [p.name for p in (*tables, entries_file) if not p.is_file()]
    if absent:
        raise SystemExit(f"{absent} missing under {source} - run `marts --only {live}` first.")
    _refuse_a_half_written_export(
        source, [*tables, entries_file], manifest_name=config.LIVE_ENTRIES
    )

    entries = json.loads(entries_file.read_text(encoding="utf-8"))
    if set(entries) != set(names):
        raise SystemExit(f"{entries_file} does not describe exactly the live {live} marts.")
    key_of = {p: MARTS_PREFIX + p.name for p in tables}

    s3 = _client()
    _read_marts_manifest(s3, bucket, names)
    pending = _changed(tables, _existing(s3, bucket, MARTS_PREFIX), key_of)
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        sent = sum(pool.map(lambda p: _put(s3, bucket, p, key_of[p]), pending))
    wrote_manifest = _patch_marts_manifest(s3, bucket, entries)
    log.info(
        "live %s marts: %s of %s tables sent (%s bytes), manifest %s",
        live,
        len(pending),
        len(tables),
        f"{sent:,}",
        "patched" if wrote_manifest else "unchanged",
    )


def upload_tree(name: str, bucket: str | None = None) -> None:
    """Push `global/<name>/` alone, sweeping only inside it: `atlantis` or `players`.

    The jobs that publish between nightlies have no full export on disk, so `upload_all`
    would delete everything else in the bucket. File names are the same night to night, so
    a nightly that lands in between overwrites them with its own copy and breaks nothing;
    the next run of the job publishes its newer one again.
    """
    source = config.WEB_DATA
    prefix = f"global/{name}/"
    tree = source / prefix
    files = sorted(p for p in tree.rglob("*") if p.is_file() and p.suffix != ".tmp")
    if not any(p.name == "index.json.br" for p in files):
        raise SystemExit(f"no index.json.br under {tree} - run `export --only {name}` first.")
    key_of = {p: p.relative_to(source).as_posix() for p in files}

    s3 = _client()
    bucket = _bucket(bucket)
    remote = _existing(s3, bucket, prefix)
    index = tree / "index.json.br"
    # The index last: it names what the rest of the tree holds, so that must already be there.
    pending = [p for p in _changed(files, remote, key_of) if p != index]
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        list(pool.map(lambda p: _put(s3, bucket, p, key_of[p]), pending))
    _put(s3, bucket, index, key_of[index])
    _delete_keys(s3, bucket, set(remote) - set(key_of.values()))
    log.info("%s upload: %s of %s files sent to %s", name, len(pending) + 1, len(files), prefix)


def upload_all(source: Path | None = None, bucket: str | None = None) -> None:
    source = source or config.WEB_DATA
    bucket = _bucket(bucket)
    if not source.exists():
        raise SystemExit(f"{source} does not exist - run `znhstry export` first.")

    files = sorted(p for p in source.rglob("*") if p.is_file())
    _refuse_a_half_written_export(source, files)

    s3 = _client()
    # Manifests last: a client that reads one must find every shard it names.
    manifests = [p for p in files if p.name.endswith(".json") and p.suffix != ".br"]
    shards = [p for p in files if p not in set(manifests)]
    key_of = {p: p.relative_to(source).as_posix() for p in files}

    remote = _existing(s3, bucket)

    # Most of the export never changes. Positions, names, lookups and zone ids
    # describe where places are and what they are called; the export rewrites
    # them every run, byte for byte identically, and sending them again is pure
    # waste - about 21 MB and 800 objects a night. Skipping on a matching ETag
    # also means a re-upload after an interrupted run costs almost nothing.
    # The skip compares bodies, not headers, so an object whose Cache-Control
    # policy changed but whose bytes did not would keep the old header forever.
    # That is what the force flag is for.
    pending = _changed(shards, remote, key_of)
    skipped = len(shards) - len(pending)

    log.info(
        "uploading %s objects to %s (%s unchanged, skipped)",
        f"{len(pending) + len(manifests):,}",
        bucket,
        f"{skipped:,}",
    )

    done = 0
    total_bytes = 0

    def send(path: Path) -> int:
        return _put(s3, bucket, path, key_of[path])

    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        for size in pool.map(send, pending):
            done += 1
            total_bytes += size
            if done % 250 == 0:
                log.info("  %s / %s", f"{done:,}", f"{len(pending):,}")

    # The manifest always goes, even when identical: it is the cheap file, and
    # a client that finds a stale one finds shards that no longer exist.
    for path in manifests:
        total_bytes += send(path)

    # Orphans from a previous layout, and last of all. Until the new manifest
    # lands, every client is still reading the old one - and the old one names
    # exactly these keys, so deleting them any earlier empties the map for
    # anyone mid-load.
    #
    # The archive and marts prefixes are excluded, not merely absent from `key_of`:
    # they live in this bucket and are not part of the export, so without this line
    # publishing the site would delete the only off-machine copy of the raw layer.
    fenced = (ARCHIVE_PREFIX, MARTS_PREFIX)
    stale = {k for k in remote if not k.startswith(fenced)} - set(key_of.values())
    if stale:
        log.info("removing %s orphaned objects", f"{len(stale):,}")
        _delete_keys(s3, bucket, stale)

    log.info(
        "upload complete: %s sent, %s skipped, %s MB",
        f"{len(pending) + len(manifests):,}",
        f"{skipped:,}",
        f"{total_bytes / 1e6:.1f}",
    )
