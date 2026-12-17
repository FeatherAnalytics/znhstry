# The API

Read-only JSON over HTTPS for zone standings and changes, player profiles, the leaderboards, the Atlantis tournament and the Calculator. A Cloudflare Worker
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
- **`fields` picks what comes back, on every endpoint:** a comma-separated list, with dots for nested values, such as `fields=zone_id,description,swarm,activity.swarm.net`. Where the response is a list it picks from each row, and the counts and dates around the list stay. In a POST body it can also be a JSON list.
- **A misspelled parameter or field is an error**, never ignored. Field names are checked against the rows found, so an empty list accepts any.
- Names and values such as `Swarm` are matched in any case.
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

Zones within a radius of a zone, the center included, filtered and sorted. **Returns the first 100 in sort order**; `matching_zones` is how many there are in all and `totals` is the bots in all of them.

| Parameter | Values |
|---|---|
| `radius` | Required. Up to 2,000 km or 1,242 miles |
| `unit` | `km` (default) or `mi` |
| `control` | `legion`, `swarm`, `faceless` or `none`. QONQR's holder, which a zone keeps after its last bot is gone |
| `has` | Zones with these bots in them now: `bots` (any), a faction, or everyone else's as `non_legion`, `non_swarm`, `non_faceless` |
| `days` | Adds each zone's `activity` over the last N days. Required by `held`, `lost`, `gained`, `changed`, `daily` and the activity sorts |
| `held` | A faction that controlled the zone at any point in the window, whoever has it now |
| `lost`, `gained` | Net over the window. One faction, a comma-separated list (`legion,swarm`: each of them), `any` (at least one faction) or `total` (all bots together) |
| `changed` | Same values, for any movement, including bots that came and went |
| `sort` | `distance` (default), `last_update`, or any `has` value for the most of those bots; with `days`: `changed`, `gained`, `lost`, or one faction as `swarm_lost`, `legion_gained` and so on |
| `order` | `asc` or `desc`. Distance defaults to nearest first, everything else to largest or newest first |
| `limit` | How many zones to return, 100 by default. Not with `all` |
| `all` | `true` returns every match, up to 50,000. Beyond that it is an error, never a cut-off list |
| `daily` | `true` adds `daily`, one row per day of the window with the bots per faction in all matching zones together, for a chart |

Different filters combine: a zone must match all of them.

**`daily` follows one fixed set of zones**, the ones matching now, back through the window. It counts every match, not only the zones returned, so `limit=1` gets a chart without the list. Long windows over wide areas are slow: 1,000 miles takes about a second for a year and 7 for the whole record, locally.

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
# zones Swarm held at any point in the last 7 days that now hold other factions' bots, most first
/v1/zones/1536350/nearby?radius=1000&unit=mi&days=7&held=swarm&has=non_swarm&sort=non_swarm
# bots per faction within 25 miles, day by day for 30 days
/v1/zones/1536350/nearby?radius=25&unit=mi&days=30&daily=true&limit=1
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

`start`, the state when the window opens, then every update in it, oldest first. 30 days by default, or any `from` and `to`.

**For a chart, add `daily=true`.** It replaces `updates` with one row per day, each holding the counts that day ended with. A day with no updates repeats the day before and has `updates: 0`, so there are no gaps to fill.

```json
{"zone_id": 9420, "from": "2026-12-09", "to": "2026-12-16", "start": {"...": "..."}, "daily": [
  {"date": "2026-12-10", "recorded": true, "control": "swarm", "swarm": 756948740, "faceless": 0, "legion": 0, "updates": 1}]}
```

### `GET /v1/players/{name}`

One player by exact name, in any case: faction, level, status, rank, start date, `medals_earned` out of 45, and `leaderboards`, their standing on the newest reading of each board they are on. Add `fields=medals` for the medals themselves, each true or false; they are left out otherwise.

- **Profiles are re-read about every 28 days**, sooner for some ([data.md](data.md)). `last_checked_at` says when.
- `found: false` means QONQR showed no profile at the last check. The fields then hold the last one seen, or null if there never was one.
- `start_date` is null until a profile's next refresh if it was last read before we collected that date.

### `GET /v1/players`

Players matching every filter given. The first 100, by name unless sorted; `matching_players` is how many there are in all.

| Parameter | Values |
|---|---|
| `name` | Part of a name, in any case |
| `faction`, `status` | One or a comma-separated list. Statuses: `active`, `on leave`, `missing in action`, `retired`, `fallen` |
| `min_level`, `max_level`, `min_medals`, `max_medals` | Inclusive |
| `has_medal`, `missing_medal` | One or a comma-separated list: the player has, or lacks, every one |
| `sort`, `order` | `name` (default), `level`, `medals_earned`, `rank_points`, `start_date` or `last_checked_at`; all but `name` start with the largest or newest |
| `limit`, `all` | As for zones |

Rows are the player lookup's without `leaderboards`.

```
# everyone with all 45 medals
/v1/players?min_medals=45&fields=name,faction,status
# active Swarm players by level
/v1/players?faction=swarm&status=active&sort=level
```

### `GET /v1/leaderboards`

The seven boards, what each measures and its first and newest reading: `world`, `bot_kills`, `captures`, `zone_leads`, `harvest`, `recruit`, `ordnance`.

### `GET /v1/leaderboards/{board}`

The first 100 players by rank, with `matching_players` for how many there are in all. `world` lists 50 players and the others about 500.

| Parameter | Values |
|---|---|
| `date` | The reading on that date, or the newest one before it. Default the newest. Readings start 2026-12-05 |
| `days` | Compares with the reading N days earlier: adds `previous_rank`, `previous_value`, `value_change` and `rank_change` (positive is up). Null for a player who was not on the board then |
| `faction` | `legion`, `swarm` or `faceless`. Ranks stay those of the whole board |
| `sort`, `order` | `rank` (default), or with `days`, `value_change` or `rank_change`, largest first |
| `limit`, `all` | As for zones |

```
# who killed the most bots in the last 7 days, among the board's 500
/v1/leaderboards/bot_kills?days=7&sort=value_change&limit=10
```

### `GET /v1/atlantis`

The tournament's nineteen zones at its newest reading: bots per faction, `holder`, and `change` since the reading before. Also `zones_held` per faction, `totals`, and the tournament's dates, `running` and `winner`. During a tournament we read it every five minutes and the API follows a few minutes later; between tournaments this is the final standings.

| Parameter | Values |
|---|---|
| `month` | `YYYY-MM`. Default the newest tournament |
| `minutes` | Measures `change` against the reading nearest to N minutes earlier. `compared_with` says which it was |

`zone` is the position (`Prime`, `Legion 1` to `6`, `Swarm 1` to `6`, `Faceless 1` to `6`) and `name` is what the site called it that month. `holder` is whoever has the most bots there.

### `GET /v1/atlantis/history`

The same over time, oldest first, each row with its `change` from the row before: all nineteen zones together with `zones_held`, or one zone with its `holder`.

| Parameter | Values |
|---|---|
| `month` | As above |
| `zone` | One position, such as `Prime` or `Legion%201` |
| `every` | Minutes: keeps the last reading of each stretch that long, so `every=60` is hourly |
| `limit`, `all` | The newest 100 by default |

```
# one zone, hour by hour, for a chart
/v1/atlantis/history?zone=Prime&every=60&all=true
```

### `GET /v1/atlantis/tournaments`

Every tournament on record. Readings are every five minutes from 2026-12, 30 minutes to an hour apart from 2026-09 to 2026-11, and one or two for each earlier month on record.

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
- `api/schema.sql` is the database: current zones, every event, one `snapshots` row per complete day, players, every leaderboard reading, and every Atlantis reading. It is always rebuildable from `data/raw`, so it is never the only copy.
- It loads the whole record, not a recent slice: most zones have not changed in months, and their state is their last event however old.

## How it stays current

| Workflow | When | What |
|---|---|---|
| `nightly.yml`, job `api` | After the nightly's main job, even one that failed | `api-sync` sends the days, profiles, leaderboard and Atlantis readings D1 lacks |
| `atlantis.yml`, last step | Every five minutes of a tournament | `api-sync --only atlantis` sends the new reading |
| `deploy-api.yml` | A merge touching `api/` or `web/lib/depot.ts` | Deploys the Worker's code and key |
| `rebuild-api.yml` | By hand | Drops and reloads the whole database |

- **`api-sync` compares update counts per day** and sends any day that differs, so a missed night heals itself and a second run sends nothing. Each day goes as one batch, its `snapshots` row last. It then checks D1's row counts against the record and fails red if they disagree.
- **It uses D1's query endpoint, not a file import**, because an import takes the database offline while it runs. The rebuild does import, so the API is down until it finishes.
- **When a sync fails the API keeps serving its last complete day.** A day's values corrected upstream without changing its update count are not noticed; rebuild for that.

## Going live

1. Turn on the Workers Paid plan ($5 a month). The free plan caps a database at 500 MB and 100,000 row writes a day.
2. Add two repository secrets: `CLOUDFLARE_D1_TOKEN`, a Cloudflare token with only Account → D1 → Edit, and `ZNHSTRY_API_KEY`, a long random string callers will send.
3. Merge, then run **Rebuild the API database**. It creates the database and loads it.
4. Set the repository variable `API_ENABLED` to `true`, then run **Deploy the API**.
