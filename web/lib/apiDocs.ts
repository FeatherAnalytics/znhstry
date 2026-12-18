/** The API reference: what the API page shows, and what `api/test/docs.test.ts` holds the Worker to. */

export const API_ORIGIN = "https://api.znhstry.com";
export const MARTS_ORIGIN = "https://data.znhstry.com/marts";

/** The published Parquet tables behind each part of the API, for anyone who wants all of it. */
export const BULK_TABLES = [
  { what: "Zones", tables: ["dim_zone", "fct_zone_events"] },
  { what: "Players", tables: ["dim_player", "fct_player_profile"] },
  { what: "Leaderboards", tables: ["fct_leaderboard_entry"] },
  { what: "Atlantis", tables: ["stg_atlantis_zones", "stg_atlantis_tournaments"] },
];

export interface Parameter {
  name: string;
  values: string;
}

export interface Example {
  ask: string;
  path: string;
}

export interface Endpoint {
  id: string;
  title: string;
  path: string;
  summary: string;
  parameters: Parameter[];
  notes: string[];
  examples: Example[];
  response: string;
}

const LIMIT: Parameter = { name: "limit", values: "How many to return. 100 by default." };
const MONTH: Parameter = { name: "month", values: "YYYY-MM. Default: the newest tournament." };
const LISTING: Parameter[] = [
  { name: "sort", values: "distance (default), last_update_at, or any value of has. With days also gained, lost, changed, or one faction, such as swarm_lost or legion_gained." },
  { name: "order", values: "asc or desc. Nearest first for distance, otherwise largest or newest first." },
  LIMIT,
  { name: "all", values: "true returns every match, up to 50,000. Beyond that it is an error." },
];
const NEARBY_NOTES = [
  "A zone must match every filter you send.",
  "matching_zones and totals cover every match, not just the zones returned. limit is a top-N, not a page: for everything, use all=true or the bulk files.",
  "Wide searches are limited to 10 a minute: wider than 310 miles (500 km), or wider than 62 miles (100 km) with days.",
];
const AREA: Parameter[] = [
  { name: "radius", values: "Required. Up to 1,242 miles or 2,000 km." },
  { name: "unit", values: "km (default) or mi." },
  { name: "control", values: "Who controls the zone now: legion, swarm, faceless or none. A zone keeps its holder after the last bot is gone." },
  { name: "has", values: "Whose bots are in the zone now: bots (anyone's), legion, swarm, faceless, non_legion, non_swarm or non_faceless." },
  { name: "days", values: "Looks over the last N days and adds each zone's activity. The next four need it. At most 366 past 62 miles (100 km)." },
  { name: "held", values: "A faction that controlled the zone at any point in those days." },
  { name: "lost", values: "Zones with fewer bots than when the window opened: one faction, a list such as legion,swarm (each of them), any (at least one) or total (all bots together)." },
  { name: "gained", values: "The same, for zones with more bots." },
  { name: "changed", values: "The same, for any movement, including bots that came and went." },
];
const FROM_TO: Parameter[] = [
  { name: "days", values: "The last N days, ending at to. Send this or from, not both." },
  { name: "from", values: "YYYY-MM-DD. The window opens at the end of this day, so it is the day before the first one you want: 2026-11-30 for all of December, and 2012-07-29 for the start of the record." },
  { name: "to", values: "YYYY-MM-DD. The window closes at the end of this day. Default: the newest snapshot." },
];

export const ENDPOINTS: Endpoint[] = [
  {
    id: "snapshots",
    title: "Snapshots",
    path: "/v1/snapshots",
    summary: "The newest complete day of zone data, and the one before it.",
    parameters: [],
    notes: [
      "A snapshot is every zone as it stood at the end of one UTC day, and its ID is that date.",
      "To wait for new data, check every 5 minutes from 00:45 UTC until latest.id is yesterday's date. It is usually ready by 01:15 UTC.",
    ],
    examples: [{ ask: "Is yesterday's data ready?", path: "/v1/snapshots?fields=latest.id" }],
    response: `{
  "latest": {
    "id": "2026-12-16",
    "as_of": "2026-12-17T00:00:00Z",
    "last_update_at": "2026-12-16T23:59:58Z",
    "loaded_at": "2026-12-17T00:56:40Z",
    "zone_updates": 1873
  },
  "previous": { "id": "2026-12-15", ... },
  "earliest_id": "2012-07-30"
}`,
  },
  {
    id: "nearby",
    title: "Zones in a radius",
    path: "/v1/zones/{id}/nearby",
    summary: "Zones around a zone, filtered and sorted, with the bots in each.",
    parameters: [...AREA, ...LISTING],
    notes: NEARBY_NOTES,
    examples: [
      { ask: "Every zone within 25 miles", path: "/v1/zones/1536350/nearby?radius=25&unit=mi&all=true" },
      { ask: "Zones within 30 miles that changed in the last 3 days", path: "/v1/zones/1536350/nearby?radius=30&unit=mi&days=3&changed=any" },
      { ask: "Swarm zones within 1,000 miles that lost the most Swarm bots in 3 days", path: "/v1/zones/1536350/nearby?radius=1000&unit=mi&control=swarm&days=3&lost=swarm&sort=swarm_lost" },
      { ask: "Zones Swarm held in the last 7 days that now have other factions' bots in them", path: "/v1/zones/1536350/nearby?radius=1000&unit=mi&days=7&held=swarm&has=non_swarm&sort=non_swarm" },
    ],
    response: `{
  "snapshot_id": "2026-12-16",
  "center_zone_id": 1536350,
  "center": { "latitude": 32.91068, "longitude": -96.5311 },
  "radius": 25,
  "unit": "mi",
  "window": { "from": "2026-12-09", "to": "2026-12-16" },
  "matching_zones": 138,
  "returned_zones": 100,
  "totals": { "swarm": 1457726, "faceless": 228086942, "legion": 77129960 },
  "zones": [
    {
      "zone_id": 1536350,
      "description": "Dalrock",
      "country_id": 233,
      "country": "United States",
      "region_id": 3549,
      "region": "Texas",
      "latitude": 32.91068,
      "longitude": -96.5311,
      "distance": 0,
      "recorded": true,
      "control": "legion",
      "swarm": 0,
      "faceless": 517,
      "legion": 1530969,
      "captured_at": "2019-03-12T10:01:10Z",
      "last_update_at": "2026-10-24T03:19:02Z",
      "activity": {
        "updates": 0,
        "active_days": 0,
        "control_changes": 0,
        "swarm": { "net": 0, "added": 0, "removed": 0 },
        ...
      }
    },
    ...
  ]
}`,
  },
  {
    id: "nearby-point",
    title: "Zones around a point",
    path: "/v1/zones/nearby",
    summary: "The same search around a latitude and longitude, for when you know a place and not a zone ID.",
    parameters: [
      { name: "lat", values: "Required. Latitude, -90 to 90." },
      { name: "lon", values: "Required. Longitude, -180 to 180." },
      ...AREA,
      ...LISTING,
    ],
    notes: NEARBY_NOTES,
    examples: [
      { ask: "The 10 zones nearest a point", path: "/v1/zones/nearby?lat=32.91&lon=-96.53&radius=10&unit=mi&limit=10" },
      { ask: "Just their IDs and names", path: "/v1/zones/nearby?lat=32.91&lon=-96.53&radius=10&unit=mi&limit=10&fields=zone_id,description,distance" },
    ],
    response: `{
  "snapshot_id": "2026-12-16",
  "center": { "latitude": 32.91, "longitude": -96.53 },
  "radius": 10,
  "unit": "mi",
  "window": null,
  "matching_zones": 28,
  "returned_zones": 10,
  "totals": { "swarm": 0, "faceless": 3028, "legion": 27341443 },
  "zones": [
    { "zone_id": 1536350, "description": "Dalrock", "distance": 0.079, ... },
    ...
  ]
}`,
  },
  {
    id: "zone",
    title: "One zone",
    path: "/v1/zones/{id}",
    summary: "A zone as it stands in the newest snapshot.",
    parameters: [],
    notes: ["control is QONQR's holder, which a zone keeps after its last bot is gone. The three counts say who has bots there."],
    examples: [{ ask: "Dalrock now", path: "/v1/zones/1536350" }],
    response: `{
  "snapshot_id": "2026-12-16",
  "zone_id": 1536350,
  "description": "Dalrock",
  "country_id": 233,
  "country": "United States",
  "region_id": 3549,
  "region": "Texas",
  "latitude": 32.91068,
  "longitude": -96.5311,
  "recorded": true,
  "control": "legion",
  "swarm": 0,
  "faceless": 517,
  "legion": 1530969,
  "captured_at": "2019-03-12T10:01:10Z",
  "last_update_at": "2026-10-24T03:19:02Z"
}`,
  },
  {
    id: "nearby-history",
    title: "An area over time",
    path: "/v1/zones/{id}/nearby/history",
    summary: "The bots per faction in all matching zones together, one row per day, ready to chart.",
    parameters: AREA,
    notes: [
      "30 days by default, so anything wider than 62 miles (100 km) counts as a wide search.",
      "It follows the zones that match now back through the window, so control=swarm charts today's Swarm zones.",
    ],
    examples: [
      { ask: "Everything within 25 miles, for 30 days", path: "/v1/zones/1536350/nearby/history?radius=25&unit=mi" },
      { ask: "Legion's zones within 100 miles, for a year", path: "/v1/zones/1536350/nearby/history?radius=100&unit=mi&control=legion&days=365" },
    ],
    response: `{
  "snapshot_id": "2026-12-16",
  "center_zone_id": 1536350,
  "center": { "latitude": 32.91068, "longitude": -96.5311 },
  "radius": 25,
  "unit": "mi",
  "window": { "from": "2026-11-16", "to": "2026-12-16" },
  "matching_zones": 138,
  "readings": [
    ...
    { "date": "2026-12-15", "swarm": 1457411, "faceless": 228083323, "legion": 77153940, "updates": 7 },
    { "date": "2026-12-16", "swarm": 1457726, "faceless": 228086942, "legion": 77129960, "updates": 3 }
  ]
}`,
  },
  {
    id: "history",
    title: "One zone over time",
    path: "/v1/zones/{id}/history",
    summary: "Every update to a zone, or one row per day for a chart.",
    parameters: [
      { name: "daily", values: "true returns one row per day with the counts that day ended on, quiet days included." },
      ...FROM_TO,
    ],
    notes: ["30 days by default. The record starts on 2012-07-30.", "start is the zone as it stood when the window opened.", "Without daily=true there is one row per update, with its exact time."],
    examples: [
      { ask: "30 days, ready to chart", path: "/v1/zones/1536350/history?days=30&daily=true" },
      { ask: "The zone's whole history, every update", path: "/v1/zones/1536350/history?from=2012-07-29" },
    ],
    response: `{
  "zone_id": 1536350,
  "description": "Dalrock",
  "window": { "from": "2026-11-16", "to": "2026-12-16" },
  "start": { "control": "legion", "legion": 1530969, ... },
  "readings": [
    {
      "date": "2026-11-17",
      "recorded": true,
      "control": "legion",
      "swarm": 0,
      "faceless": 517,
      "legion": 1530969,
      "updates": 0
    },
    ...
  ]
}`,
  },
  {
    id: "compare",
    title: "Compare zones between two days",
    path: "/v1/zones/compare",
    summary: "Before and after counts for a list of zones, and how their bots moved in between.",
    parameters: [{ name: "zone_ids", values: "Required. 1 to 1,000 zone IDs, separated by commas." }, ...FROM_TO],
    notes: [
      "With no dates it compares the two newest snapshots.",
      "Every ID you send is answered: in zones, or in unknown_zone_ids if it is not a zone.",
      "net is after minus before. added and removed sum the steps up and down between updates, usually one a day.",
    ],
    examples: [
      { ask: "The last 30 days", path: "/v1/zones/compare?zone_ids=1536350,1534588&days=30" },
      { ask: "Two dates, only the Legion numbers", path: "/v1/zones/compare?zone_ids=1536350&from=2026-11-01&to=2026-12-01&fields=zone_id,before.legion,after.legion" },
    ],
    response: `{
  "window": { "from": "2026-11-16", "to": "2026-12-16" },
  "zones": [
    {
      "zone_id": 1536350,
      "before": { "recorded": true, "control": "legion", "legion": 1530969, ... },
      "after": { "recorded": true, "control": "legion", "legion": 1530969, ... },
      "activity": { "updates": 0, "legion": { "net": 0, "added": 0, "removed": 0 }, ... }
    },
    ...
  ],
  "unknown_zone_ids": []
}`,
  },
  {
    id: "players",
    title: "Search players",
    path: "/v1/players",
    summary: "Players matching every filter you send.",
    parameters: [
      { name: "name", values: "Part of a name." },
      { name: "faction", values: "legion, swarm or faceless. One, or a comma-separated list." },
      { name: "status", values: "active, on leave, missing in action, retired or fallen. One, or a comma-separated list." },
      { name: "min_level", values: "This level or higher." },
      { name: "max_level", values: "This level or lower." },
      { name: "min_medals", values: "At least this many of the 45 medals." },
      { name: "max_medals", values: "At most this many." },
      { name: "has_medal", values: "Medal names, comma-separated. The player has every one." },
      { name: "missing_medal", values: "Medal names, comma-separated. The player lacks every one." },
      { name: "sort", values: "name (default), level, medals_earned, rank_points, start_date or last_checked_at." },
      { name: "order", values: "asc or desc. Largest or newest first, except for name." },
      LIMIT,
      { name: "all", values: "true returns every match." },
    ],
    notes: ["Add fields=medals to get the medals themselves; they are left out otherwise."],
    examples: [
      { ask: "Everyone with all 45 medals", path: "/v1/players?min_medals=45&fields=name,faction,status" },
      { ask: "Active Swarm players, highest level first", path: "/v1/players?faction=swarm&status=active&sort=level" },
      { ask: "43 or more medals but no Super Recruiter", path: "/v1/players?min_medals=43&missing_medal=super%20recruiter" },
    ],
    response: `{
  "matching_players": 2,
  "returned_players": 2,
  "players": [
    { "name": "poopascoopa", "faction": "swarm", "status": "active" },
    { "name": "zartec2487", "faction": "faceless", "status": "retired" }
  ]
}`,
  },
  {
    id: "player",
    title: "Look up one player",
    path: "/v1/players/{name}",
    summary: "A player's profile and where they stand on each leaderboard.",
    parameters: [],
    notes: [
      "Profiles are re-read about every 28 days. last_checked_at says when.",
      "found is false when QONQR showed no profile at the last check. The profile is then the last one it did show, read at profile_fetched_at.",
      "Medals are counted in medals_earned. Add fields=medals for the list.",
    ],
    examples: [
      { ask: "A profile", path: "/v1/players/poopascoopa" },
      { ask: "Just the medals", path: "/v1/players/poopascoopa?fields=medals" },
    ],
    response: `{
  "name": "poopascoopa",
  "faction": "swarm",
  "level": 232,
  "status": "active",
  "current_rank": "Sergeant Major",
  "rank_points": 147,
  "current_rank_achieved_on": "2016-10-20",
  "start_date": "2012-12-20",
  "medals_earned": 45,
  "found": true,
  "profile_fetched_at": "2026-12-05T22:45:09Z",
  "last_checked_at": "2026-12-05T22:45:09Z",
  "leaderboards": [
    { "board": "bot_kills", "date": "2026-12-17", "rank": 16, "value": 773785506 },
    ...
  ]
}`,
  },
  {
    id: "leaderboards",
    title: "List the leaderboards",
    path: "/v1/leaderboards",
    summary: "The seven boards, what each one measures, and its first and newest reading.",
    parameters: [],
    notes: [],
    examples: [{ ask: "All seven", path: "/v1/leaderboards" }],
    response: `{
  "boards": [
    {
      "board": "world",
      "latest": "2026-12-17",
      "earliest": "2026-12-05",
      "measures": "bots deployed right now"
    },
    ...
  ]
}`,
  },
  {
    id: "leaderboard",
    title: "Read a leaderboard",
    path: "/v1/leaderboards/{board}",
    summary: "One board: world, bot_kills, captures, zone_leads, harvest, recruit or ordnance.",
    parameters: [
      { name: "date", values: "YYYY-MM-DD. The reading on that day, or the newest before it. Default: the newest." },
      { name: "days", values: "Compares with the reading N days earlier, or the newest before that, and adds how each player's value and rank changed. compared_with says which." },
      { name: "faction", values: "legion, swarm or faceless. Ranks stay those of the whole board." },
      { name: "sort", values: "rank (default). With days also value_change or rank_change." },
      { name: "order", values: "asc or desc. Best rank first, or largest change first." },
      LIMIT,
      { name: "all", values: "true returns the whole board." },
    ],
    notes: [
      "World lists 50 players, the others about 500.",
      "Readings start on 2026-12-05.",
      "A player who was not on the earlier reading has null changes. One who has left the board is not listed.",
    ],
    examples: [
      { ask: "Who killed the most bots in the last 7 days?", path: "/v1/leaderboards/bot_kills?days=7&sort=value_change&limit=10" },
      { ask: "Legion players by lifetime captures", path: "/v1/leaderboards/captures?faction=legion" },
    ],
    response: `{
  "board": "bot_kills",
  "measures": "bots killed, lifetime",
  "date": "2026-12-17",
  "compared_with": "2026-12-10",
  "matching_players": 500,
  "returned_players": 10,
  "players": [
    {
      "rank": 164,
      "name": "NuclearCowboyz",
      "faction": "swarm",
      "value": 245948740,
      "previous_rank": 167,
      "previous_value": 242743462,
      "value_change": 3205278,
      "rank_change": 3
    },
    ...
  ]
}`,
  },
  {
    id: "atlantis",
    title: "Atlantis standings",
    path: "/v1/atlantis",
    summary: "The tournament's 19 zones: bots, who holds each, and what changed. Every 5 minutes while one is running, the final standings otherwise.",
    parameters: [MONTH, { name: "minutes", values: "Measures change over about this many minutes. Default: since the reading before." }],
    notes: ["holder is the faction with the most bots in the zone.", "zone is the position. name is what QONQR called it that month."],
    examples: [
      { ask: "The standings now", path: "/v1/atlantis" },
      { ask: "What changed in the last hour", path: "/v1/atlantis?minutes=60&fields=zone,holder,change" },
    ],
    response: `{
  "month": "2026-12",
  "running": false,
  "starts_at": "2026-12-01T00:00:00Z",
  "ends_at": "2026-12-06T00:00:00Z",
  "stacking_days": 1,
  "battle_days": 4,
  "winner": "swarm",
  "observed_at": "2026-12-06T00:02:46Z",
  "compared_with": "2026-12-05T23:57:45Z",
  "zones_held": { "swarm": 15, "faceless": 2, "legion": 2, "none": 0 },
  "totals": { "swarm": 20487427, "faceless": 1540160, "legion": 2960446 },
  "zones": [
    {
      "zone": "Prime",
      "name": "Atlantis Prime",
      "cubes_allowed": false,
      "holder": "swarm",
      "swarm": 1625824,
      "faceless": 0,
      "legion": 0,
      "change": { "swarm": 0, "faceless": 0, "legion": 0 }
    },
    ...
  ]
}`,
  },
  {
    id: "atlantis-history",
    title: "Atlantis over time",
    path: "/v1/atlantis/history",
    summary: "A tournament's readings, oldest first, for all 19 zones together or just one.",
    parameters: [
      MONTH,
      { name: "zone", values: "Prime, or a side and number from 1 to 6, such as Legion 1. Default: all 19 together." },
      { name: "every", values: "Keeps one reading per this many minutes. 60 is hourly." },
      { name: "limit", values: "How many of the newest readings to return. 100 by default." },
      { name: "all", values: "true returns the whole tournament." },
    ],
    notes: ["Readings are 5 minutes apart from December 2026, 30 to 60 from September 2026, and one or two per tournament before that."],
    examples: [
      { ask: "Atlantis Prime, hour by hour", path: "/v1/atlantis/history?zone=Prime&every=60&all=true" },
      { ask: "Zones held by each faction, hour by hour", path: "/v1/atlantis/history?every=60&all=true&fields=observed_at,zones_held" },
    ],
    response: `{
  "month": "2026-12",
  "zone": "Prime",
  "matching_readings": 119,
  "returned_readings": 119,
  "readings": [
    ...
    {
      "observed_at": "2026-12-05T23:57:45Z",
      "holder": "swarm",
      "swarm": 1625824,
      "faceless": 0,
      "legion": 0,
      "change": { "swarm": 1150, "faceless": 0, "legion": 0 }
    }
  ]
}`,
  },
  {
    id: "atlantis-tournaments",
    title: "List the tournaments",
    path: "/v1/atlantis/tournaments",
    summary: "Every tournament on record, newest first, with its dates and winner.",
    parameters: [],
    notes: [],
    examples: [{ ask: "Who won each month?", path: "/v1/atlantis/tournaments?fields=month,winner" }],
    response: `{
  "tournaments": [
    { "month": "2026-12", "winner": "swarm" },
    ...
  ]
}`,
  },
  {
    id: "calculator",
    title: "Calculator",
    path: "/v1/calculator",
    summary: "What a number of launches takes: bots, energy, refreshes, Cubes and ordnance.",
    parameters: [
      { name: "formation", values: "Required. Such as Nanomissile or Bot Booster. A wrong name returns the full list." },
      { name: "launches", values: "Required. Up to 1,000,000." },
    ],
    notes: ["Assumes no bots or energy banked.", "Cubes cover the refreshes, not buying Qredits for the ordnance."],
    examples: [{ ask: "14 Absorber launches", path: "/v1/calculator?formation=Absorber&launches=14" }],
    response: `{
  "formation": "Absorber",
  "launches": 14,
  "bots": 28000,
  "energy": 350,
  "nanobot_refreshes": 6,
  "energy_refreshes": 4,
  "cubes": { "nanobot_refreshes": 6, "energy_refreshes": 1, "total": 7 },
  "ordnance": { "name": "Absorbers", "quantity": 14, "qredits": 28000 }
}`,
  },
  {
    id: "calculator-cubes",
    title: "Cubes for refreshes",
    path: "/v1/calculator/cubes",
    summary: "The Cubes a number of refreshes costs. Send either or both.",
    parameters: [
      { name: "nanobot_refreshes", values: "One Cube each." },
      { name: "energy_refreshes", values: "Four to a Cube." },
    ],
    notes: [],
    examples: [{ ask: "39 energy refreshes", path: "/v1/calculator/cubes?energy_refreshes=39" }],
    response: `{
  "nanobot_refreshes": 0,
  "energy_refreshes": 39,
  "cubes": { "nanobot_refreshes": 0, "energy_refreshes": 10, "total": 10 }
}`,
  },
];
