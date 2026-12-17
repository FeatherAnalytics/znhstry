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

- **Limits are per caller address:** 60 requests a minute, and 10 a minute for searches wider than 500 km. Cloudflare counts them per location, so they are a brake, not an exact quota.
- **The 10 exists because a wide search reads up to about a million rows or more**, and D1 answers one query at a time. Past 500 km the window is also capped at 366 days: 2,000 km over 5,000 days read 60 million rows and held the database for 9 seconds.
- **Nothing caps the bill.** The plan includes 25 billion rows read a month, then $0.001 a million. Cloudflare's Workers spending limit covers requests and CPU, not D1, so set an email alert.
- Any website may call it from the browser (CORS is open). Answers may be cached for a minute.

## What the words mean

- **A snapshot is the state at the end of one UTC day, and its ID is that date.** `2026-12-16` is every update before `2026-12-17T00:00:00Z`. A day appears only once it has finished and loaded.
- **A window runs from the end of `from` to the end of `to`.** `days: 7` is the newest snapshot against the one seven days earlier.
- **`recorded: false` is a zone with no update on record by then**, so its zeros are not a reading. An ID that is not a zone is in `unknown_zone_ids`.
- **`control` is QONQR's holder**, which a zone keeps after its last bot is gone. Atlantis `holder` is whoever has the most bots, because the portal gives no holder there.
- **`net` is after minus before; `added` and `removed` add up the steps between updates**, usually one a day, so bots launched and destroyed between two updates never show. `lost` and `gained` filter on the net.
- **A misspelled parameter or field is an error.** Field names are checked against the rows found, so an empty list accepts any.

## How it is put together

- `pipeline/src/znhstry/api_db.py` reads `data/raw` directly, so it needs no warehouse build. It drops the newest, unfinished day.
- `api/schema.sql` is the database: current zones, every event, one `snapshots` row per complete day, players, every leaderboard reading, and every Atlantis reading. It is always rebuildable from `data/raw`, so it is never the only copy.
- It loads the whole record, not a recent slice: most zones have not changed in months, and their state is their last event however old.

## How it stays current

| Workflow | When | What |
|---|---|---|
| `nightly.yml`, job `api` | After the nightly's main job, even one that failed | `api-sync` sends the days, profiles, leaderboard and Atlantis readings D1 lacks |
| `atlantis.yml`, last step | Every five minutes of a tournament | `api-sync --only atlantis` sends the new reading |
| `deploy-api.yml` | A merge touching `api/` or `web/lib/depot.ts` | Deploys the Worker's code |
| `rebuild-api.yml` | By hand | Drops and reloads the whole database |

- **`api-sync` compares update counts per day** and sends any day that differs, so a missed night heals itself and a second run sends nothing. Each day goes as one batch, its `snapshots` row last. It then checks D1's row counts against the record and fails red if they disagree.
- **It uses D1's query endpoint, not a file import**, because an import takes the database offline while it runs. The rebuild does import, so the API is down until it finishes.
- **When a sync fails the API keeps serving its last complete day.** A day's values corrected upstream without changing its update count are not noticed; rebuild for that.

## Going live

1. Turn on the Workers Paid plan ($5 a month). The free plan caps a database at 500 MB and 100,000 row writes a day.
2. Add the repository secret `CLOUDFLARE_D1_TOKEN`: a Cloudflare token with only Account → D1 → Edit.
3. Merge. The site then deploys with its API page, whose links fail until step 4 is done. Run **Rebuild the API database**. It creates the database and loads it.
4. Set the repository variable `API_ENABLED` to `true`, then run **Deploy the API**.
