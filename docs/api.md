# The API

Read-only JSON over HTTPS for zone standings and changes, plus the Calculator. A Cloudflare Worker
(`api/`) reading a D1 database, meant for `api.znhstry.com`. **Off until the repository variable `API_ENABLED` is `true`**; see [Going live](#going-live).

## Run it locally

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
| `days` | Adds each zone's `activity` over the last N days. Required by the next two rows and by the activity sorts |
| `lost`, `gained` | Net over the window. One faction, a comma-separated list (`legion,swarm`: each of them), `any` (at least one faction) or `total` (all bots together) |
| `changed` | Same values, for any movement, including bots that came and went |
| `sort` | `distance` (default), `bots`, `legion`, `swarm`, `faceless`, `last_update`; with `days`: `changed`, `gained`, `lost`, or one faction as `swarm_lost`, `legion_gained` and so on |
| `order` | `asc` or `desc`. Distance defaults to nearest first, everything else to largest or newest first |
| `limit` | How many zones to return, 100 by default. Not with `all` |
| `all` | `true` returns every match, up to 50,000. Beyond that it is an error, never a cut-off list |

Different filters combine: a zone must match all of them.

```
# every zone within 25 miles
/v1/zones/1536350/nearby?radius=25&unit=mi&all=true
# zones within 30 miles whose bot count changed in the last 3 days
/v1/zones/1536350/nearby?radius=30&unit=mi&days=3&changed=any
# Legion zones within 10 miles with fewer Legion bots than 30 days ago
/v1/zones/1536350/nearby?radius=10&unit=mi&control=legion&days=30&lost=legion
# Swarm zones within 1,000 miles that lost Swarm bots in the last 3 days, biggest losses first
/v1/zones/1536350/nearby?radius=1000&unit=mi&control=swarm&days=3&lost=swarm&sort=swarm_lost
# of those, the one holding the most Legion bots
/v1/zones/1536350/nearby?radius=1000&unit=mi&control=swarm&days=3&lost=swarm&sort=legion&limit=1
```

```json
{"snapshot_id": "2026-12-16", "center_zone_id": 1536350, "radius": 1000, "unit": "mi",
 "window": {"from": "2026-12-13", "to": "2026-12-16"}, "matching_zones": 85, "returned_zones": 1, "zones": [
  {"zone_id": 1379509, "description": "Houston", "distance": 228.118, "control": "swarm",
   "swarm": 16711606, "faceless": 0, "legion": 4200, "...": "...",
   "activity": {"swarm": {"net": -33802, "added": "...", "removed": "..."}, "...": "..."}}]}
```

### `POST /v1/zones/compare`

Body: `{"zone_ids": [9420, 2], "days": 30}`, up to 1,000 IDs, and every ID sent is answered. With no dates it compares the two newest snapshots.

Each zone carries `before`, `after` and `activity`: `updates`, `active_days`, `control_changes`, and per faction `net`, `added` and `removed`. `net` is after minus before; the other two add up the steps between updates, usually one a day, so bots launched and destroyed between two updates never show. A zone's first update counts as added from zero.

### `GET /v1/zones/{id}/history?days=30`

`start`, the state when the window opens, then every update in it, oldest first. 30 days by default.

### `GET /v1/calculator?formation=Bot%20Booster&launches=100`

```json
{"formation": "Absorber", "launches": 14, "bots": 28000, "energy": 350, "nanobot_refreshes": 6, "energy_refreshes": 4,
 "cubes": {"nanobot_refreshes": 6, "energy_refreshes": 1, "total": 7},
 "ordnance": {"name": "Absorbers", "quantity": 14, "qredits": 28000}}
```

The site's own arithmetic (`web/lib/depot.ts`), assuming no bots or energy banked. `ordnance` is null for the free formations. Cubes cover the refreshes only, not exchanging Cubes for the Qredits. An unknown formation returns the list of valid names.

### `GET /v1/calculator/cubes?nanobot_refreshes=10&energy_refreshes=39`

Cubes for refreshes you have already counted; either or both. One Cube makes one nanobot refresh or four energy refreshes.

## How it is put together

- `pipeline/src/znhstry/api_db.py` reads `data/raw` directly, so it needs no warehouse build. It drops the newest, unfinished day.
- `api/schema.sql` is the database: current zones, every event, and one `snapshots` row per complete day, written last. It is always rebuildable from `data/raw`, so it is never the only copy.
- It loads the whole record, not a recent slice: most zones have not changed in months, and their state is their last event however old.

## How it stays current

| Workflow | When | What |
|---|---|---|
| `nightly.yml`, job `api` | After the nightly's main job, even one that failed | `api-sync` sends the days D1 lacks |
| `deploy-api.yml` | A merge touching `api/` or `web/lib/depot.ts` | Deploys the Worker's code and key |
| `rebuild-api.yml` | By hand | Drops and reloads the whole database |

- **`api-sync` compares update counts per day** and sends any day that differs, so a missed night heals itself and a second run sends nothing. Each day goes as one batch, its `snapshots` row last. It then checks D1's zone and event totals against the record and fails red if they disagree.
- **It uses D1's query endpoint, not a file import**, because an import takes the database offline while it runs. The rebuild does import, so the API is down until it finishes.
- **When a sync fails the API keeps serving its last complete day.** A day's values corrected upstream without changing its update count are not noticed; rebuild for that.

## Going live

1. Turn on the Workers Paid plan ($5 a month). The free plan caps a database at 500 MB and 100,000 row writes a day.
2. Add two repository secrets: `CLOUDFLARE_D1_TOKEN`, a Cloudflare token with only Account → D1 → Edit, and `ZNHSTRY_API_KEY`, a long random string callers will send.
3. Merge, then run **Rebuild the API database**. It creates the database and loads it.
4. Set the repository variable `API_ENABLED` to `true`, then run **Deploy the API**.
