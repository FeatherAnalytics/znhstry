# Data sources and facts

## Where the data comes from

QONQR publishes its own zone data to a public Dropbox folder; the portal pages in the table below are read as well.
Link list: `pipeline/src/znhstry/dropbox_links.txt`.
The column reference is in `pipeline/src/znhstry/schema.py` (dtypes) and the CSV headers themselves.

| | What | Cadence |
|---|---|---|
| `dailyzoneupdates-NN.csv` | every zone that changed that day, 31-slot ring | daily |
| `Countries.csv`, `Regions.csv` | lookups | rarely |
| `portal.qonqr.com` | battle reports, one HTML page per report | ten a day |
| `portal.qonqr.com/Atlantis` | the monthly tournament leaderboard and zone counts | every 5 minutes, tournament days only |
| `portal.qonqr.com/Player/Details` | player level, faction, status, current rank, start date (Private) and 45 medal flags; login-only, one page per player | four batches a day (`player-refresh.yml`), 175 per batch, queued by `profiles._targets` |
| `portal.qonqr.com/Leaderboard/*` | the seven top-level boards' rank, player, faction and value, plus the World page's Total Zones and Uncaptured; login-only | nightly; a board that fails is retried once after the rest and otherwise left for the next night, and the run fails red only when a board has gone seven days unread |
| `portal.qonqr.com/Leaderboard/Country/*`, `/Region/*` | player names only, a one-time seed (`seed-names`) for the profile queue; never their numbers | once |
| `portal.qonqr.com/Depot/Exchange` | the day's cube-to-Qredit exchange rate; login-only | nightly, before the warehouse build; skipped without the `QONQR_*` secrets |
| `neon-ninja/QONQR_zonedata` | `exchange_rates.csv`, backfills for dates we did not read ourselves (2023-10-16 onward); only missing dates are added, and it has agreed with every date we read | by hand, when the nightly has missed days |
| `web.archive.org` | cached copies of the Atlantis page | one-off, 31 snapshots 2019-07 to 2026-06 |

**Slot `NN` is the day of the month and QONQR overwrites it in place.** Nothing in the
filename says which month, so a stale slot is indistinguishable from a fresh one until it
is parsed — slot 03 holding July while slot 01 holds August is the normal resting state in
the first days of a month, not a fault.

**The dump is written just after midnight UTC, so slot `NN` holds all of day `NN` plus the
first seconds of day `NN+1`.** That sliver is load-bearing: it is the only proof that day
`NN` was read completely. `plan_slots` treats a day as finished only when events *after* it
are on disk, because a max date of `NN` alone means slot `NN-1` was the last one read and
`NN` is still a fragment.

**A gap is permanent the moment two missing days need the same slot.** The ring's reach
is the months being wrapped, not a flat 31 days: slots are days of the month, so a window
spanning February needs slots 01–03 twice, and Dropbox only holds the newer month.
`plan_slots` raises on any plan with a duplicate slot number rather than fetching it and
appending the wrong month's events under a successful exit code — counting distinct slots
is exact and subsumes the 31-day case, since any 32 consecutive days repeat one. Restore
from R2 instead. `tests/test_ingest.py` pins the February case.

**Dropbox needs `?dl=1` and answers no freshness question.** Without it you get an HTML
interstitial with a 200 status, which is why `_download` checks the body starts with a
known header rather than trusting the status. There is no `Last-Modified` on the response
and no year in the filename, so "has today landed" costs a full fetch and parse — which is
why the nightly runs once on a timer instead of polling.

**Do not add a third-party mirror.** `neon-ninja/QONQR_zonedata` loads these same CSVs
into a MySQL `changelog` behind a public SQL API, and reading it adds a dependency without
adding data — it is an accumulation of the files above and nothing more. Their git history
is not a fallback either: they force-push, so a shallow clone cannot pull.

### Battle reports are scraped, and the limits are not tuning knobs

`portal.qonqr.com` is the game's own live web server rendering one page per report, not a
bulk endpoint. Collecting from it is tolerated rather than invited, so `portal.py` fetches
**serially**, waits `PORTAL_MIN_INTERVAL` between requests, and only asks for report
numbers it does not already have. A normal run costs one index page and stops.

- **`PORTAL_MAX_PER_RUN` caps a catch-up** so an outage resumes over several runs instead
  of crawling thousands of pages at once. Do not raise it to "just get caught up".
- **Most Active Zones only names today's ten.** Reports from a missed day appear on no
  index anywhere, so the span between what we hold and what is listed is walked by number.
- **A report number with no report is normal.** Real reports are sparse across their number
  range, so misses are counted and stepped over, never raised. Because roughly half the
  range is empty, the walk's progress cannot be read off the reports on disk —
  `data/raw/battlestats/checked_through.txt` records the highest number actually asked
  for, or a batch of dead numbers is re-walked every night forever.
- **A page the parser cannot read is logged by number and skipped, never raised.** One
  moved layout must not discard the 39 other pages a run already paid rate-limited
  requests for.
- **`Date` on a report page is US month-first** — `8/7/2026` is 7 August. Parsed with an
  explicit format, because for any day under 13 the wrong reading is also a valid date and
  the error would be silent and up to eleven months wrong.
- **Numbers use a plain space for thousands** (`1 666`).
- **`Faction` on a per-player row is the player's faction when the page was served, not
  when the battle happened.** The portal renders it from the profile live, so the backfill
  — which walks report numbers descending, a band a night — stamps every row it collects
  with whatever faction each player holds that night. `FetchedAtUtc` records when the claim
  was true; rows written before it exists are null. The report's own header totals are
  historical, which is what makes the disagreement visible: sum the per-player launches by
  row faction and compare against `Legion/Swarm/Faceless Total Launches`. Reports scraped
  near their battle date match exactly; old ones put launches under factions the header
  says never launched at all.
- **Every report's player list is in `battlestats.parquet` as one string; the per-player rows under `battlestats/players/` cover mostly tournament reports.** The one-time backfill walked tournament reports only, so few regular reports have per-player rows. `stg_battle_players` reads the rows where they exist and unpacks the string for the rest (groups of five: rank, name, launches, bots killed, bots lost), and `fct_battle_player` publishes every player in every report. Faction and badges exist only on the per-player rows, so they are null for most regular reports. The profile queue reads names from the string too; reading the rows alone missed thousands of regular-report players.
- The parser builds column names from the page's own stat labels and each cell's CSS
  class, which is what makes new rows land in the seeded history's exact 77 columns.
  `pipeline/tests/test_portal.py` pins that contract against a real saved page.

### The Atlantis tournament leaderboard

`portal.qonqr.com/Atlantis` is one page: the monthly tournament's leaderboard, its nineteen
zones, and the month's rules. `uv run python -m znhstry atlantis` reads it and writes four
Parquet tables under `data/raw/atlantis/`, which R2 holds under `raw/atlantis/` —
`restore --prefix atlantis/` pulls them back and `archive --prefix atlantis/` pushes them.

| | Key | Holds |
|---|---|---|
| `leaderboard/year=YYYY/` | `(ObservedAtUtc, Faction, PlayerName)` | launches and the two badges |
| `zones/year=YYYY/` | `(ObservedAtUtc, Zone)` | the three faction counts |
| `zone_months/` | `(Month, Zone)` | the month's zone name and `CubesAllowed` |
| `tournaments/` | `(Month)` | stacking days, battle days, the end |

**The schedule is read off the page, not configured.** A tournament starts 00:00 UTC on the
1st of each month and the page states `Stacking Days: N  Battle Days: M`; the end is start
plus N+M days. The job fetches every five minutes while a tournament is running and not at all
between them. The first run at or after the end is the final pull. A `state.json` beside the
data carries `next_run_at`, and the Worker reads it from the public bucket before deciding
whether to dispatch, so an idle tick costs one small read, no workflow run and no request to
the game. The workflow's own gate applies the same rule and stops a doubled dispatch before
checkout. Both fail when the state file returns anything but 200 or 404, so a broken origin
cannot turn into a five-minute scrape between tournaments.

**A Cloudflare Worker dispatches the Atlantis workflow, because GitHub's scheduler does not.**
GitHub's cron skipped the Atlantis schedule outright for hours at a time and runs the nightly
hours late; Cloudflare cron triggers fire on time. `trigger/` is a Worker whose
`scheduled` handler calls `workflow_dispatch` on `atlantis.yml` every five minutes (:02, :07, … :57) when a collection is due and on `nightly.yml`
at 00:45 UTC, deployed by `deploy-trigger.yml`. On the :07 tick at 03, 09, 15 and 21 UTC it also starts `player-refresh.yml`; every dispatch is attempted before any failure is raised. The nightly keeps its own `schedule:`
as the fallback. Atlantis has none: GitHub cannot hold a five-minute cadence, and in November 2026 its half-hourly fallback fired 22 of 288 ticks and covered nothing the Worker missed. A Worker that stops dispatching leaves no red run, so `atlantis-watchdog.yml` is the alarm: hourly on days 1 to 8, on GitHub's own scheduler so it does not depend on Cloudflare, it fails when `next_run_at` is more than twenty minutes in the past. That covers a dead Worker, a refused dispatch and failing collection runs alike. The Worker also throws when a dispatch or the state read fails, which marks the invocation failed in its cron log. `next_run_at` is the next five-minute boundary after a collection, so a second run inside the same five minutes reads `run=false` — a true no-op. The nightly's `plan_slots` asks only for missing days, but "Collect battle reports" can open the publish gate when new reports arrived, so a doubled nightly republishes in that case — harmless, not a no-op. The Worker's `GITHUB_TOKEN` is a fine-grained token with Actions:
Read and write on this repository and on `FeatherAnalytics/featheranalytics.github.io`, pushed from the repository secret
`ATLANTIS_DISPATCH_TOKEN` on every deploy. It has no expiry; rotating it is replacing that
secret and re-running `deploy-trigger.yml`.

**The same Worker rebuilds featheranalytics.dev on the 10th of each month.** That site's hero chart reads `marts/fct_global_daily.parquet` at build time and shows complete months only, so on the nightly tick of the 10th the Worker also dispatches `deploy.yml` in `FeatherAnalytics/featheranalytics.github.io`. By the 10th the previous month is long published and the month's Atlantis tournament is most likely over. The dispatch lives here because that repository goes more than 60 days without a commit, which is when GitHub disables a `schedule:`. `refresh-site.yml` starts the same deploy by hand with the same token, which is also the way to check the token still reaches that repository.

**Every Atlantis run publishes what it collected, to the site and to the marts.** After archiving the raw rows it builds the Atlantis models, exports `global/atlantis/` for the Atlantis page, and writes and uploads the five live marts under `marts/`, so the page, the query console and the MCP server's `read_parquet` on those tables are as fresh as the last collection, about five minutes during a tournament, rather than the last nightly. The other Atlantis marts (`fct_atlantis_placement`, `dim_atlantis_tournament_derived`, `fct_atlantis_zone_month_derived`) are the nightly's. See "The marts, as Parquet" in [export.md](export.md). A failure there turns the run red after the raw data is archived, so no collected row depends on it.

**The Atlantis job and `wayback.yml` are the two writers of `raw/atlantis/`.** Both share the `atlantis` concurrency group so they never run in parallel. A full `archive` with no `--prefix` neither uploads nor sweeps that subtree, so a laptop or the nightly holding a stale copy cannot overwrite collected rows or delete keys it never fetched.

**The banner names the winner, and only after the end.** During the battle the page's
`main-banner` h1 reads "The battle for Atlantis is under way."; afterwards it reads "The
Swarm are victorious!" over "The battle for Atlantis has ended.", and the page keeps the
final board and the schedule under that banner until the next tournament starts. `Winner`
in `tournaments/` is parsed from it and is null on every row written during the battle. A
forced run after the final pull writes only the tournaments row, so it backfills the winner
without recording the post-tournament board as part of the battle.

**A player can drop off the board and return, and that is ordinary play.** `fct_atlantis_player_interval` then has one interval spanning the whole absence, and all of the launches made across it land on the observation where the player returns. `fct_atlantis_faction_interval` keeps one row per observation with `minutes` taken from the faction's own observations, so its rate divides by the same gap the Atlantis page uses. `launches_total` is a sum over whoever is on the board, so it dips when a player leaves and jumps by their whole count on return; `launches_gained` is the steadier series. `fct_atlantis_payout` covers the last observation only, so a player absent from it has no payout row.

**Launch counts reset to zero each month, and a player can appear under more than one
faction in a month.** That is why faction is in the leaderboard key. Rank is not stored; it
is derived, with ties sharing a rank the way the site shows them.

**`Zone` is a stable position key, never the site's name.** `Prime`, then `Legion 1`..`6`,
`Swarm 1`..`6`, `Faceless 1`..`6`, numbered from the apex of each faction's triangle, left
to right, top to bottom. Positions 1-3 are named after players and change monthly; 4-6 are
formation zones like `L DEF SHOCK` whose names can also change. The site's name for the
month is `ZoneName` in `zone_months`. The triangle's faction is read from the letter prefix
on its formation zones, not from position.

- **`TournamentMillionKills`** is the page's `atlantis-gold` badge: 1,000,000+ kills in
  the current tournament. **`WeeklyMillionKills`** is the `gold-star` badge: 1,000,000+
  kills this week outside the tournament, where weeks start 00:00 UTC Sunday.
- **`CubesAllowed`** is true when the zone's rule text that month says use of refresh and
  recharge is allowed. Rules are per position, so `Swarm 1` and `Legion 1` share one.
- **Counts use a plain space for thousands**, the same as the battle reports.
- **One request every five minutes and no retries in a run.** It is the game's live server.

**`Source` is `'portal'` for rows from the live page and `'wayback'` for rows from the Internet Archive.** The `wayback` command is rerunnable; the merge is keyed so re-ingesting a snapshot is a no-op. Formation zones in 2021-era snapshots were named `Swarm Grunt`, `Legion Melee` etc. rather than `S DEF SHOCK`; `_triangle_faction` recognizes both the letter prefix and the full faction-word prefix. When a triangle has no formation zone (every December so far, and 2021-01) the faction is read from the page's own leaderboard, unanimously over at least three of its six names. A wayback month has one observation per snapshot, so it has no intervals.

### Atlantis marts

Marts built from the staging views above, plus derived-history marts from battle reports and zone names. All materialized as tables.

| | Grain | Sort key |
|---|---|---|
| `fct_atlantis_player_interval` | player + faction + pair of consecutive observations | `(tournament_month, faction, player_name, observed_at)` |
| `fct_atlantis_faction_interval` | faction + observation with at least one interval | `(tournament_month, faction, observed_at)` |
| `fct_atlantis_zone_interval` | zone + pair of consecutive observations | `(tournament_month, zone, observed_at)` |
| `dim_atlantis_tournament` | one row per tournament month | `(tournament_month)` |
| `fct_atlantis_payout` | player + faction at the last observation | `(tournament_month, faction, player_name)` |
| `fct_atlantis_zone_player_daily` | player + zone + day from battle reports | `(battle_date, battle_report_number, rank, player_name)` |
| `dim_atlantis_tournament_derived` | one row per report month | `(tournament_month)` |
| `fct_atlantis_player_month_derived` | player + attributed faction per month | `(tournament_month, faction, player_name)` |
| `fct_atlantis_zone_month_derived` | zone name + triangle per month | `(tournament_month, triangle, zone_name)` |
| `fct_atlantis_placement` | player + faction per month finished top three | `(tournament_month, faction, player_name)` |
| `dim_atlantis_player` | player with a top-three finish, case-folded | `(lower(player_name))` |

**Placement rule (the game's own).** Rank the three factions by zones held at the last observation, where a zone's holder is the faction with the largest count (ties break Legion > Swarm > Faceless, matching `export.py`'s `_leader`; a tie has not occurred in the data and cannot be resolved from it). When two factions hold the same number of zones, the one holding Prime ranks higher; if neither holds Prime, total bots across all nineteen zones breaks it.

**Top-three rule.** Positions 1-3 of each triangle are named after the previous month's first, second and third by launches in that faction, so a name in month M is a finish in M - 1. The first tournament was 2014-06, so its zones honor no finish. Sources, in order of precedence per faction-month: the page's own zone positions (`page`); the month's final board (`board`), which agrees with the page on every podium spot both cover, and whose ties on launches stay unordered unless the next month's page breaks them; the prior month's battle-report launch rank (`battle-reports`), which agrees with the page on most zones but not all, because each report lists at most 50 players; `elimination` when the other two names are placed; and `unordered` for a finish that is certainly top three with no known order. Only the board collected hourly from 2026-09 is a full record — earlier boards are Wayback snapshots and the rest is aggregated from reports. December triangles have no formation zones and name all six positions, so a December name the inference cannot place is dropped rather than counted. Zone IDs are shuffled within a triangle and say nothing about position. Zone names vary in case across months and sometimes spell a player differently or under an old name; `atlantis_zone_name_aliases` maps those, and every match ignores case.

**Payout rule.** The game divides each placement's pool across the faction proportionally to launches. Pool amounts live in the `atlantis_pools` seed as an as-of table keyed by `effective_from`; a month with different pools is one appended row. The current pools are 10,000,000 / 4,000,000 / 1,000,000 for first / second / third.

**Faction attribution (`znhstry attribute`).** A pipeline step that writes `data/raw/battlestats/player_factions/rows.parquet`, keyed `(Month, PlayerName)`, with `Faction`, `FactionSource`, `IsMercenary`, `MercenaryEvidence`. Runs in the nightly after `battlestats` and before `dbt build`. Per player-month the faction is the first hit in a five-step precedence chain: (a) the month's board where one exists (`FactionSource = 'board'`), (b) an override seed (`'override'`), (c) the report's own launch totals (`'report-totals'`), (d) zone-name evidence from the next month's triangle (`'zone-name'`), (e) the player's scraped faction (`'scraped'`). Mercenary detection runs separately over the results: `same-month` (two factions in one month, from the board or the report totals), `zone-names` (named a zone in another faction's triangle), `across-months` (different confirmed factions across months). Players without an attribution row get `Unconfirmed` in the mart.

**`report-totals` is the only per-battle faction evidence the page preserves.** A report whose header shows exactly one faction with launches was fought by that faction alone, so everyone who launched in it was of that faction — and unlike the row's own `Faction`, those totals are stored with the battle rather than rendered from a profile when the page is served. It covers 21,075 player-months against the board's 6,291, and where both exist they agree on 3,838 of 3,871 (99.1%); the 33 that differ are months where the board records whose leaderboard a player scored on and the totals record what they actually launched, which for a mercenary are different questions with different true answers. Ambiguous months — a player launching in single-faction reports of two different factions, 175 of them — fall through to the next rung and are flagged `same-month` instead.

**The scraped rung never feeds mercenary detection.** The backfill walks report numbers descending, a band a night, so a player who changes faction between two nights has their history split at that band. Reading that split as switching would flag the collection rather than the player.

**Interval grain.** A player's first observation in a month yields no interval row. `launches_gained` is never negative in the data; it is kept as is, not clamped. `launches_per_hour` is `launches_gained / minutes * 60`, where `minutes` is the gap between consecutive observations. The page says "per hour" and never "per minute".

## Data facts (measured, not guessed)

- **The record starts at release, 2012-07-30.** `config.RECORD_START`. Everything before
  it is pre-release testing — 11 scattered events from 2012-05-19 to 07-29, plus the 29
  backfill sentinel rows dated 2010-01-01 — so "All time" means the life of the game
  rather than the life of the table. The cut is one `zone_events` view that every export
  query reads instead of `fct_zone_events`; filtering each query on its own
  would drift. The view re-dates the pre-release rows to the release rather than dropping
  them, so the bots they carry are the record's opening balance. The warehouse keeps the
  full record, so this is reversible.
- **`changelog` is a sparse event stream.** A row exists only when a zone's counts or
  control state changed.
- **Carry-forward is the core modeling problem.** A large share of ever-active zones
  last changed years ago. Any time-window slice that ignores older events loses
  their state entirely.
- **Pre-2012 rows are backfill sentinels.** Only **29** of them carry
  any bots. Everything else is genuinely zero, so pre-first-event state is treated as zero.
  Those 29 live in `changelog/year=2010/` and are the whole of the starting state.
- **Before late 2018 the changelog is a thin stream of first sightings, not the game's
  history.** Zone-days with any predecessor: **1 in 2017**, 39,698 in 2018, then over a
  million a year. So for 2012–2017 almost every row is a zone's first ever observation and
  essentially nothing can be seen to *change*.

  Zones by year of first event ramp 1,311 (2012) → 356,228 (2017) → **475,582 (2018)**, then
  fall to roughly 50k a year. Part of that rise is real — first sightings step from ~22k a
  month through April 2017 to ~34k from May and hold, right after the in-game missile range
  increase — and part is plainly collection: the Sept–Oct 2018 months alone run 79,626 then
  20,954 then 6,953.

  **MAZ proves the early record is incomplete rather than quiet**, the same way it does for
  2019. Battle reports landing on zones with no changelog state yet: **100% in 2014** (3,568
  of 3,568), 3,609 of 3,617 in 2017, and **zero from 2019 on**. The Dallas–Fort Worth box
  holds 315 zones with no event before 2018 and all 315 first seen in Sept/Oct 2018, while
  MAZ has them among the most active zones in the world from January 2014 — Watauga is
  reported on 2014-01-01 and enters the changelog on 2018-09-22.

  The practical consequence: **"uncaptured became captured" is not answerable before late
  2018.** Over 2017-04-01 to 2019-12-31 there are 4,730 conversions we actually witnessed —
  seen empty first, then held — against 817,344 zones whose first row of any kind falls
  inside the window, and none of the 4,730 land before October 2018. Anything counting new
  captures in that period is counting the crawler. Say "first seen holding bots", never
  "captured". Not recoverable: the ring reaches back 31 days and these are 2014–2017 slots.
- **2019's gap is a collection artifact, and battlestats proves it**: 337,859 events vs
  627,035 in 2018 and 1,438,855 in 2020 — but **5,159 battle reports in 2019**, flat against
  every neighboring year. A second, independent source says the game was busy and the
  collection was not. Annotate the gap in any continuous time series; never interpolate it.
- **A large share of zones have never changed.** They are real places that
  have never been played, and the viewer draws them as faint terrain, so the export
  carries all of them (`active_only = False`). They ride in the geometry tiles and never
  appear in the display stream or an event shard.
- **`zones.*Delta` columns are useless to us** — they span the gap between the two most
  recent observations, which may be years. We recompute deltas from `changelog`.
  `TotalDelta` is also absolute (churn), never negative. Not extracted.
- **`Description` is not unique** — many zones share a name. `ZoneId` is the only key.
- **A region is not a subset of its country, and that is the game's own model.** For 447
  zones the region they point at belongs to a different country, and coordinates back the
  country every time: 155 zones pointing at West Pomeranian Voivodeship (Poland) sit at
  162°E, -10° in the Solomon Islands; 135 pointing at Northwest Territories (Canada) are in
  the DRC; likewise Tonga↔Azerbaijan (87) and East Timor↔Ukraine (68).

  **The `regions` table is not at fault** — it is correct, and identical in `Regions.csv`
  and the SQL mirror (3,799 rows, same values). The proof is Kingston, Norfolk Island
  (zone 27425): region 3869 is `Islands` under Norfolk Island and is right there in the
  table, but the zone points at 3868, `Islands` under South Georgia. The game renders
  "Islands" regardless, so the two share a name and the error is invisible in-game.

  Only that one zone is recoverable by matching the region name under the correct country.
  The other 446 point at a region whose name exists nowhere under their country — the
  Solomon Islands zones point at 2452 when that country's regions are 2746–2753, so it is
  wholesale wrong rather than off by one. Not worth a repair rule that fires once.

  **QONQR's own site counts a country by `CountryId` and a region by `RegionId`,
  independently, and we match it.** Their figures: Poland 44,080 zones, West Pomeranian
  Voivodeship 1,890, Northwest Territories 198. The first comes from `CountryId` and the
  other two from `RegionId` alone, contradicted zones included. So the region ids are the
  game's real state rather than an import artifact, and its hierarchy genuinely files a
  zone at 162°E in the Solomon Islands under a Polish voivodeship.

  **The cost is that regions do not sum to their country**, and anything presenting them
  as a partition has to say so:

  | Country | By `CountryId` | Its regions by `RegionId` |
  |---|---|---|
  | Poland | 44,080 | 44,235 |
  | Ukraine | 26,105 | 26,173 |
  | Canada | 7,688 | 7,823 |
  | Azerbaijan | 4,647 | 4,734 |
  | Solomon Islands | 2,736 | 2,581 |
  | DR Congo | 21,443 | 21,308 |

  Selecting Northwest Territories therefore draws 198 zones across Canada and the Congo,
  and the camera frames both. That is strange to look at and is what the game says. The
  alternative — a total no player can reconcile against their own screen — is worse than a
  region that reaches across an ocean.

  The data dictionary documents both join paths as equivalent. They are not, and neither
  is a correction of the other: `CountryId` answers "where is this zone", `RegionId`
  answers "which region does the game file it under", and a query has to know which
  question it is asking.
- **`battlestats` column names contain spaces** and need backticks.
  `Country = 'Atlantis'` marks **tournament** zones — see below. Not test data.
- **Battlestats is a daily leaderboard, not a log of every fight.** QONQR publishes a fixed
  number of reports a day from its Most Active Zones page: exactly 10 on most
  covered days, 27–29 on most of the rest. A row means *this zone was among the most active
  in the world that day* — never relabel it "battles that day", which would imply every other
  active zone was quiet. No zone is reported twice in a day, so battle grain and
  zone-day grain coincide. Coverage starts 2014-01-01, eighteen months after release.
- **`players` counts faction-player pairs, not people.** A player who launched for two
  factions in the same zone on the same day is counted once under each, so the header
  count can exceed the number of distinct handles in the report's own player list — report
  131137 says 4 players and lists 3. Say "active players" and never "people", and treat any
  per-player count derived from `players` as an upper bound.

  This is **not** the 2019 faction-split fault, and conflating the two will send someone
  down the wrong road. That one is a shortfall — the header total is *higher* than the three
  faction columns, on 861 reports between 2019-07-01 and 2019-09-11. Faction switching
  pushes the other way: the faction columns and the header agree with each other, and it is
  the distinct-handle count that comes out lower.

- **Atlantis is the tournament world, and its reports are real.** They run
  from 2014-06-06 onward, and they carry the heaviest fighting in
  the game — a median 36 active players against 6 for a mapped zone. Do not treat them as
  test or tutorial data.

  A tournament report is shaped differently and every field has to be read accordingly:
  **`Zone ID` is negative**, `Region` holds the owning faction (Central, Legion, Swarm,
  Faceless) rather than a place, and `Zone Name` is a player handle. None of them join
  `dim_zone` and none have coordinates.

  The negative id is the discriminator — exact and total, every one has it and no other
  report does, guarded by `tests/assert_tournament_zones_are_negative_ids.sql`.
  `fct_zone_battles` excludes them because it is a geographic model with nowhere to draw
  them, **not** because they are noise. Anything counting all battle reports reads
  `stg_battlestats`.

### changelog does not perfectly reconcile to zones

Cumulative deltas from `changelog` land slightly above the `zones` table. The gap comes
from **a small number of zones (under 0.1%)** whose last event disagrees with their `zones` row, always
with the event higher. Both come from the same daily CSV, so this is the game's own drift
rather than a mirror's two-step import, and it is expected to persist.

Three zones (`2836390`, `2836391`, `2836392`) formerly existed in `changelog` but not in
`zones`, contributing 722,697 Swarm bots to the gap. QONQR's `zones.csv` added them
around 2026-08-25, so they now join `dim_zone` normally and the gap has narrowed.
`fct_zone_events` still left-joins `dim_zone` so any future orphans land with a null
`country_id` rather than being dropped.

The remaining gap is immaterial for a visualization. It is documented rather than tested
against a threshold, because thresholds on upstream drift are brittle.


## Leaderboards

**The seven top-level boards are collected every night.** The portal errors on these pages often, so the aim is at least one reading of each board a week; the page shows each week at its newest reading. World, Bot Kills, Captures, Zone Leads, Harvest, Recruit and Ordnance: 50 players on World, 500 on the others (Recruit runs longer, because ties share a rank). `world` is the player's bots deployed right now and `zone_leads` the zones they lead right now, so both can fall; the other five are lifetime counters. The country and region leaderboards are never read for their numbers.

**Every row hides ten numbers and shows one.** The other nine are decoys computed from the real value: offset copies (`v + c`), exact copies, integer multiples (`k·v`, including 32-bit overflow, which is where negative numbers come from), rounded fractions (`v·p`), one mirrored (`C − v`) and noise. An inline script picks which column to show, differently on every load. `leaderboards.py` finds the real column two independent ways, both without running JavaScript: from the script's fixed template (`selector_index`), and from the decoys alone (`structural_values`: the real value and its offset copies differ by constants, and the multiplied decoys fit only the real one). A board is stored only when both agree on every row; otherwise it is skipped, and the run fails red once a board has gone seven days without a stored reading. Ranking order alone cannot do it, because five to eight of the ten columns are rank-ordered.

**`date` is the collection's UTC date and `most_recent` marks each board's latest collection.** It is per board, so a board the portal failed to serve keeps its previous collection as its latest.

## Player profiles

**`start_date` is when the player reached Private.** Every player starts at that rank, so it stands in for the account's start. It was added after the initial fill, so older fetches have it null and each refresh fills it in; one full rotation (about 28 days) covers everyone.

**Status is the portal's, never ours.** The portal's own tooltips define it: Active has launched recently, On Leave has not launched in 2 weeks, Missing in Action in a month, Retired in 3 months, and Fallen "was reported as deceased". Fallen is the only permanent status; a Retired player who launches again goes back to Active. We cannot derive it, because most launches happen in zones no battle report or Atlantis board covers.

**Each batch fetches 175, in this order** (`profiles._targets`):

1. Never fetched, most recently seen first.
2. Seen in a battle report or on the Atlantis board after their last fetch while their stored status was not Active. The sighting is a reason to look, not a status.
3. Status changed between the last two fetches, re-checked after 7 days, which catches each step of the ladder soon after it lands.
4. Everyone else, Retired included, oldest fetch first. Retired players come back often, so they get no slower schedule.

Fallen players are never fetched again.

At four batches a day, a full pass takes about four weeks.

**The refresh runs on its own, not in the nightly.** `player-refresh.yml` is one batch: restore, fetch up to 175, rebuild the player models, publish the `players` set of marts (`fct_player_profile`, `dim_player`) by patching only their manifest entries, and archive `players/`. The trigger Worker starts it on the Atlantis cron's :07 tick at 03, 09, 15 and 21 UTC, so it adds no cron trigger (the Workers Free plan allows five per account). It has no GitHub `schedule:` fallback: a doubled batch fetches 175 more profiles instead of doing nothing. The publish, build and archive steps run even when the fetch fails or times out, so a partial batch is kept. It and the by-name workflow share the `players` concurrency group, and a full `archive` skips `players/` (`OWNED_PREFIXES`), so the nightly never pushes its older restored copy over a batch's.

**One race is accepted because it heals.** The nightly republishes every mart, the player marts included, from the data it restored at its start. A batch that finishes between that restore and the nightly's marts upload has its two player marts overwritten with slightly older ones; the next batch, within six hours, republishes them. The raw profiles are never at risk.

**`profiles --new-only` fetches every never-fetched name and stops**, for a catch-up after new names arrive; without it the run fills its cap with refreshes once the new names run out.

**One player or a few can be fetched at once by name:** `profiles --names "a, b"`, or the `names` input of the "Player refresh batch" workflow, which also republishes the marts and archives the file. Names are checked before any request (letters, digits, `_ . -`, at most 50).

**The signed-in account is fetched from `/Player`.** Its `/Player/Details` page redirects to its own-account view, which nests the card differently, lists unearned medals as progress panels and shows no status line. The parser finds the card by its Level heading and reads only earned medals, so one parser serves both layouts, and the account whose name is `QONQR_USERNAME` gets status `Retired` (`SELF_STATUS`, set by the owner). Any other profile request that lands on a different page than it asked for is recorded as unavailable rather than parsed.

**The portal's error page doubles as "no such player".** Both redirect to `/500.html` with status 200. Three retries, then a `found = false` row, and the name goes back into the oldest-first rotation.
