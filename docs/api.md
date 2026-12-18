# The API

Read-only JSON over HTTPS for zones, players, the leaderboards, Atlantis and the Calculator. A Cloudflare Worker (`api/`) reading a D1 database, meant for `api.znhstry.com`. **Off until the repository variable `API_ENABLED` is `true`**; see [Going live](#going-live).

**The reference for callers is the site's `/api/` page.** Its content is `web/lib/apiDocs.ts`, and `api/test/docs.test.ts` fails if an endpoint or parameter is added, renamed or removed without it.

## Run it locally

From the repository root:

```bash
(cd pipeline && uv run python -m znhstry restore)   # data/raw, only if this clone has none
(cd pipeline && uv run python -m znhstry api-db)    # data/raw -> dist/api/*.sql
cd api
npm ci
npm run load                                        # fill the local D1, about a minute
npm test
npm run dev                                         # http://localhost:8787/v1/snapshots; holds the terminal
```

## Open to anyone

There is no key. The data is already public, and a key would only keep people out.

- **Limits are per caller address**, set in `api/wrangler.jsonc`. Cloudflare counts them per location, so they are a brake, not an exact quota. Cached answers do not count.
- **Wide searches have their own smaller limit** because one reads millions of rows and D1 answers one query at a time. A search is wide past 500 km, or past 100 km when it looks over a window, and a wide search's window is at most 366 days. The window matters more than the radius: 500 km of Europe over the whole record read 16.7 million rows in 3 seconds, twice what 2,000 km over a year does.
- **A third limit counts everyone's wide searches together**, per Cloudflare location. Many addresses each inside their own allowance still add up. It slows the worst case; it is not a ceiling on the account.
- **Nothing caps the bill.** The plan includes 25 billion rows read a month, then $0.001 a million. Cloudflare's Workers spending limit covers requests and CPU, not D1, so the email alert in [Going live](#going-live) is the only warning.

## Caching

`api/src/cache.ts` decides how long Cloudflare keeps an answer; a cached one never reaches the Worker or D1.

| Data | Kept |
|---|---|
| Zones, players, leaderboards | An hour, or until 00:45 UTC if that is sooner. While the new day is due but not loaded, a minute |
| Atlantis | A minute |
| Calculator | A year; its numbers do not change |

- **An hour, not a day**, so a board that only loads on the morning retry, or a correction, shows up the same morning.
- **A deploy starts with an empty cache.** After a rebuild, run **Deploy the API** to show the new data at once.
- The newest snapshot is read before the data, and loaded after everything else, so an answer is not cached for longer than the day it describes. A request that straddles the moment the nightly lands a day can pair the old snapshot ID with the new counts, and is kept a minute. A day that lands at another hour, such as a rebuild, can leave such an answer cached for up to an hour.

## What to know when changing it

- **`control` is QONQR's holder**, which a zone keeps after its last bot is gone. Atlantis `holder` is whoever has the most bots, because the portal gives no holder there.
- **Field names are checked against the rows found**, so an empty list accepts any. The caller page says so; a full response schema to close it is not worth having.
- **`from` is the day before the first day a window covers.** `2012-07-29` is accepted for that reason and nothing earlier is.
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

- **`api-sync` compares update counts per day** and sends any day that differs, so a missed night heals itself and a second run sends no days or boards. It does resend the profiles checked in the newest second D1 holds, usually one, and rewrites the few hundred Atlantis tournament and zone rows. Each day goes as one batch, after the profiles and leaderboards, with its `snapshots` row last. It then checks D1's row counts against the record and fails red if they disagree.
- **A run that stops part way leaves nothing a later run cannot finish.** Each day's batch carries its zones as they stood at the end of that day, so a zone never shows a later day's bots under an earlier snapshot. Profiles go oldest check first and resume from the newest one D1 holds. An Atlantis reading goes in one request, so it is never served short, and counts as held only with all of its zones. `test_a_top_up_stopped_anywhere_resumes_to_match_a_rebuild` stops a run at many points, including as each day lands.
- **It uses D1's query endpoint, not a file import**, because an import takes the database offline while it runs. The rebuild does import, so the API is down until it finishes.
- **When a sync fails the API keeps serving its last complete day.**
- **What a sync does not notice; rebuild for these.** A day's values corrected upstream without changing its update count. A leaderboard reading corrected without changing its row count. A zone renamed, moved or given a different country or region without an update to its bots. An Atlantis reading whose counts change after it was sent.
- **The nightly can set a tournament's row back** when the five-minute job wrote it after the nightly restored its copy. The next five-minute run, or the next nightly, puts it right.
- **The Atlantis job's API step cannot fail the run.** It is marked `continue-on-error` and leaves a warning, because the collection is already archived and the nightly sends what it missed. The nightly's `api` job is the one that fails red.

## Going live

1. Turn on the Workers Paid plan ($5 a month). The free plan caps a database at 500 MB and 100,000 row writes a day.
2. Set a billing notification on the account for D1 rows read. D1 has no spending cap.
3. Add the repository secret `CLOUDFLARE_D1_TOKEN`: a Cloudflare token with only Account → D1 → Edit. The sync and the rebuild use it.
4. Add Account → D1 → Edit to the existing `CLOUDFLARE_API_TOKEN`, which deploys the Worker and has to find its database. `CLOUDFLARE_ACCOUNT_ID` is already set.
5. Bring the API up from the branch, before the merge. GitHub runs a workflow by hand only once it is on the default branch, so the first load and deploy are these commands, from the repository root with `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_D1_TOKEN` set:

   ```bash
   (
     set -e                                   # stop at the first step that fails
     cd pipeline
     uv run python -m znhstry restore
     uv run python -m znhstry api-db
     cd ../api
     npm ci
     npx wrangler d1 create znhstry-api       # the first time only
     npm run load:remote                      # the whole database
     (cd ../pipeline && uv run python -m znhstry api-sync)   # checks the load against the record
     npx wrangler deploy
     curl -fsS https://api.znhstry.com/v1/snapshots
   )
   ```

6. Set the repository variable `API_ENABLED` to `true`, then merge. The merge runs **Deploy the API**, whose last step fails unless the live API names a snapshot, and the nightly's `api` job sends each day from then on. **Rebuild the API database** is for later schema changes.
