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

### No record is not zero

| What the response says | Meaning |
|---|---|
| `recorded: true`, counts 0 | The zone's last update left it empty |
| `recorded: false`, counts 0 | A real zone with no update on record by then |
| ID in `unknown_zone_ids` | Not a zone |
| `no_such_snapshot` error | The date is before the record, or that day has not finished and loaded |

## Endpoints

### `GET /v1/snapshots`

`latest` and `previous`, each with `id`, `as_of`, `last_update_at`, `loaded_at` and `zone_updates`.

**Readiness:** poll until `latest.id` is yesterday's UTC date. A snapshot appears only when its day is complete and loaded.

### `GET /v1/zones/{id}/nearby`

Zones within a radius of a zone, the center included, filtered and sorted. **Returns the first 100 in sort order**; `matching_zones` is how many there are in all.

| Parameter | Values |
|---|---|
| `radius` | Required. Up to 2,000 km or 1,242 miles |
| `unit` | `km` (default) or `mi` |
| `control` | `legion`, `swarm`, `faceless` or `none`. QONQR's holder, which a zone keeps after its last bot is gone |
| `days` | Adds each zone's `activity` over the last N days. Required by the next row and by the activity sorts |
| `changed`, `gained`, `lost` | `any` or a faction: only zones where those bots moved that way in the window. Combined filters must all match |
| `sort` | `distance` (default), `bots`, `legion`, `swarm`, `faceless`, `last_update`; with `days`: `changed`, `gained`, `lost`, or one faction as `swarm_lost`, `legion_gained` and so on |
| `order` | `asc` or `desc`. Distance defaults to nearest first, everything else to largest or newest first |
| `all` | `true` returns every match, up to 50,000. Beyond that it is an error, never a cut-off list |

**`lost` means any drop between two updates, even if the zone gained more than it lost.** Compare `gained` with `lost` in `activity` for the net.

```
# every zone within 25 miles
/v1/zones/1536350/nearby?radius=25&unit=mi&all=true
# zones within 30 miles whose bot count changed in the last 3 days
/v1/zones/1536350/nearby?radius=30&unit=mi&days=3&changed=any
# Legion zones within 10 miles that lost Legion bots in the last 30 days
/v1/zones/1536350/nearby?radius=10&unit=mi&control=legion&days=30&lost=legion
# Swarm zones within 1,000 miles that lost Swarm bots in the last 3 days, biggest losses first
/v1/zones/1536350/nearby?radius=1000&unit=mi&control=swarm&days=3&lost=swarm&sort=swarm_lost
```

```json
{"snapshot_id": "2026-12-16", "center_zone_id": 1536350, "radius": 10, "unit": "mi",
 "window": {"from": "2026-11-16", "to": "2026-12-16"}, "matching_zones": 1, "returned_zones": 1, "zones": [
  {"zone_id": 1534588, "description": "White Rock", "distance": 9.007, "control": "legion", "legion": 653282, "...": "...",
   "activity": {"legion": {"gained": 107280, "lost": 61384}, "...": "..."}}]}
```

### `POST /v1/zones/compare`

Body: `{"zone_ids": [9420, 2], "days": 30}`, up to 1,000 IDs, and every ID sent is answered. With no dates it compares the two newest snapshots.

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
