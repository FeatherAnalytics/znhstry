# The API

Read-only JSON over HTTPS for zone standings and changes, plus the Calculator. A Cloudflare Worker
(`api/`) reading a D1 database. **Not deployed yet**: it runs locally only, and the nightly does not update it.

## Run it

```bash
cd pipeline && uv run python -m znhstry restore   # data/raw, only if this clone has none
cd pipeline && uv run python -m znhstry api-db    # data/raw -> dist/api/*.sql
cd api && npm ci
npm run load                                      # fill the local D1, about 40 seconds
echo 'API_KEY=local-dev-key' > .dev.vars
npm run dev                                       # http://localhost:8787
npm test
```

```bash
curl -H 'Authorization: Bearer local-dev-key' localhost:8787/v1/snapshots
```

## Conventions

- **Every request sends the key** as `Authorization: Bearer <key>`. The limit is 120 requests a minute.
- **A snapshot is the state at the end of one UTC day, and its ID is that date.** `2026-12-16` is every update before `2026-12-17T00:00:00Z`.
- **A window runs from the end of `from` to the end of `to`.** Give `from` (`YYYY-MM-DD`) or `days`, not both; `to` defaults to the newest snapshot. `days: 7` is the newest snapshot against the one seven days earlier.
- Times are UTC. Errors are `{"error": {"code", "message"}}` with a 4xx or 5xx status.

### Missing is not zero

| What the response says | Meaning |
|---|---|
| `recorded: true`, counts 0 | Measured: the zone was empty |
| `recorded: false`, counts 0 | A real zone with no update on record by then. Usually never played; before late 2018 it can also mean nobody had collected it yet ([data.md](data.md)) |
| ID in `unknown_zone_ids` | Not a zone |
| `no_such_snapshot` error | The date is outside the record, or that day is not complete yet |
| Date in `partial_days`, or `partial: true` | Upstream lost most of that day: 18 days from 2021 to 2026 hold 2 to 19 updates against a usual 2,000. Counts stand as last seen |

## Endpoints

### `GET /v1/snapshots`

`latest` and `previous`, each with `id`, `as_of`, `last_update_at`, `loaded_at`, `zone_updates` and `partial`.

**Readiness:** poll until `latest.id` is yesterday's UTC date. A snapshot appears only when its day is complete and loaded.

### `GET /v1/zones/{id}/nearby?radius=25&unit=km`

Every zone within the radius, nearest first, the center included. `unit` is `km` (default, up to 100) or `mi` (up to 62.1).

```json
{"snapshot_id": "2026-12-16", "center_zone_id": 9420, "radius": 2, "unit": "mi", "count": 2, "zones": [
  {"zone_id": 9439, "description": "North Wagga", "country_id": 13, "region_id": 143,
   "latitude": -35.1, "longitude": 147.38333, "distance": 1.488, "recorded": true, "control": "swarm",
   "swarm": 17164077, "faceless": 0, "legion": 0,
   "captured_at": "2013-03-11T20:42:31Z", "last_update_at": "2026-12-12T00:21:16Z"}]}
```

Nothing is cut off, so a dense area is a large response: 100 km in central Java is about 44,000 zones and 11 MB.

### `POST /v1/zones/compare`

Body: `{"zone_ids": [9420, 2], "days": 30}`, up to 1,000 IDs. With no dates it compares the two newest snapshots.

Each zone carries `before`, `after` and `activity`: `updates`, `active_days`, `control_changes`, and bots `gained` and `lost` per faction. Gains and losses add up the steps between updates, usually one a day, so bots launched and destroyed between two updates never show. A zone's first update counts as a gain from zero.

### `GET /v1/zones/{id}/history?days=30`

`start`, the state when the window opens, then every update in it, oldest first. 30 days by default.

### `GET /v1/calculator?formation=Bot%20Booster&launches=100`

```json
{"formation": "Bot Booster", "launches": 100, "bots": 500000, "energy": 3000, "nanobot_refreshes": 100, "energy_refreshes": 30}
```

The site's own arithmetic (`web/lib/depot.ts`), assuming no bots or energy banked. An unknown formation returns the list of valid names.

## How it is put together

- `pipeline/src/znhstry/api_db.py` reads `data/raw` directly, so it needs no warehouse build. It drops the newest, unfinished day.
- `api/schema.sql` is the database: current zones, every event, and one `snapshots` row per complete day, written last. It is always rebuildable from `data/raw`.
- It loads the whole record, not a recent slice: most zones have not changed in months, and their state is their last event however old.
