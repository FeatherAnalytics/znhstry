# The API

Read-only JSON over HTTPS for zones, players, the leaderboards, Atlantis and the Calculator. A Cloudflare Worker (`api/`) reading a D1 database, meant for `api.znhstry.com`. **Off until the repository variable `API_ENABLED` is `true`**; see [Going live](#going-live).

**The reference for callers is the site's `/api/` page.** Its content is `web/lib/apiDocs.ts`, and `api/test/docs.test.ts` fails if an endpoint or parameter is added, renamed or removed without it.

## Run it locally

```bash
cd pipeline && uv run python -m znhstry restore   # data/raw, only if this clone has none
cd pipeline && uv run python -m znhstry api-db    # data/raw -> dist/api/*.sql
cd api && npm ci
npm run load                                      # fill the local D1, about 40 seconds
npm run dev                                       # http://localhost:8787/v1/snapshots
npm test
```

## Open to anyone

There is no key. The data is already public, and a key would only keep people out.

- **Limits are per caller address**, set in `api/wrangler.jsonc`. Cloudflare counts them per location, so they are a brake, not an exact quota. Cached answers do not count.
- **Wide searches have their own smaller limit** because one reads up to a few million rows and D1 answers one query at a time. Their window is capped too: 2,000 km over 5,000 days read 60 million rows and held the database for 9 seconds.
- **Nothing caps the bill.** The plan includes 25 billion rows read a month, then $0.001 a million. Cloudflare's Workers spending limit covers requests and CPU, not D1, so set an email alert.

## Caching

`api/src/cache.ts` decides how long Cloudflare keeps an answer; a cached one never reaches the Worker or D1.

| Data | Kept |
|---|---|
| Zones, players, leaderboards | An hour, or until 00:45 UTC if that is sooner. While the new day is due but not loaded, a minute |
| Atlantis | A minute |
| Calculator | A year; its numbers do not change |

- **An hour, not a day**, so a board that only loads on the morning retry, or a correction, shows up the same morning.
- **A deploy starts with an empty cache.** After a rebuild, run **Deploy the API** to show the new data at once.
- The newest snapshot is read before the data, and loaded after everything else, so an answer can never be older than the day it is cached under.

## What to know when changing it

- **`control` is QONQR's holder**, which a zone keeps after its last bot is gone. Atlantis `holder` is whoever has the most bots, because the portal gives no holder there.
- **Field names are checked against the rows found**, so an empty list accepts any.
- **Changing `api/schema.sql` needs a rebuild**, and the merge deploys the Worker at once. Expect errors on changed tables until **Rebuild the API database** finishes.

## How it is put together

- `pipeline/src/znhstry/api_db.py` reads `data/raw` directly, so it needs no warehouse build. It drops the newest, unfinished day.
- `api/schema.sql` is the database: current zones, every event, one `snapshots` row per complete day, players, every leaderboard reading, and every Atlantis reading. It is always rebuildable from `data/raw`, so it is never the only copy.
- It loads the whole record, not a recent slice: most zones have not changed in months, and their state is their last event however old.

## How it stays current

| Workflow | When | What |
|---|---|---|
| `nightly.yml`, job `api` | After the nightly's main job, even one that failed | `api-sync` sends the days, profiles, leaderboard and Atlantis readings D1 lacks |
| `atlantis.yml`, last step | Every five minutes of a tournament | `api-sync --only atlantis` sends the new reading of the current month |
| `deploy-api.yml` | A merge touching `api/` or `web/lib/depot.ts` | Deploys the Worker's code |
| `rebuild-api.yml` | By hand | Drops and reloads the whole database |

- **`api-sync` compares update counts per day** and sends any day that differs, so a missed night heals itself and a second run sends nothing. Each day goes as one batch, after the profiles and leaderboards, with its `snapshots` row last. It then checks D1's row counts against the record and fails red if they disagree.
- **It uses D1's query endpoint, not a file import**, because an import takes the database offline while it runs. The rebuild does import, so the API is down until it finishes.
- **When a sync fails the API keeps serving its last complete day.** A day's values corrected upstream without changing its update count are not noticed; rebuild for that.

## Going live

1. Turn on the Workers Paid plan ($5 a month). The free plan caps a database at 500 MB and 100,000 row writes a day.
2. Add the repository secret `CLOUDFLARE_D1_TOKEN`: a Cloudflare token with only Account → D1 → Edit.
3. Merge. The site then deploys with its API page, whose links fail until step 4 is done. Run **Rebuild the API database**. It creates the database and loads it.
4. Set the repository variable `API_ENABLED` to `true`, then run **Deploy the API**.
