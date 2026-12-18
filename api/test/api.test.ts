import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { cacheHeaders } from "../src/cache.ts";
import worker, { type Env } from "../src/index.ts";

const root = new URL("..", import.meta.url);
const proxy = await getPlatformProxy<Env>({ configPath: new URL("wrangler.jsonc", root).pathname, persist: false });
const env: Env = proxy.env;
const seconds = (iso: string) => Date.parse(iso) / 1000;

async function call(path: string) {
  const response = await worker.fetch(new Request(`https://api.test/v1${path}`), env);
  return { status: response.status, body: (await response.json()) as any };
}

before(async () => {
  const schema = readFileSync(new URL("schema.sql", root), "utf8").replace(/^--.*$/gm, "");
  const zone = (id: number, lat: number, lon: number) =>
    `INSERT INTO zones VALUES (${id}, 'Zone ${id}', 1, 'Fiji', 1, 'Northern', ${lat}, ${lon}, ${Math.floor(lat)}, 0, 0, 0, 0, NULL, NULL)`;
  const event = (id: number, at: string, control: number, swarm: number) =>
    `INSERT INTO events VALUES (${id}, ${seconds(at)}, ${control}, 0, ${swarm}, 0, NULL)`;
  const statements = [
    ...schema.split(";").filter((sql) => sql.trim()),
    // 1 and 2 are 1.11 km apart across the antimeridian and a latitude band; 3 is far away.
    zone(1, -0.001, 179.995),
    zone(2, 0.001, -179.995),
    zone(3, 40, 10),
    event(1, "2026-12-14T12:00:00Z", 2, 500),
    event(1, "2026-12-15T23:59:59Z", 2, 800),
    event(1, "2026-12-16T00:00:00Z", 0, 0),
    "INSERT INTO snapshots VALUES ('2026-12-15', 1, 0, 0), ('2026-12-16', 1, 0, 0)",
  ];
  await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
});
after(() => proxy.dispose());

test("the radius reaches across the antimeridian and stops at its edge", async () => {
  const ids = async (radius: number) =>
    (await call(`/zones/1/nearby?radius=${radius}`)).body.zones.map((zone: any) => zone.zone_id);
  assert.deepEqual(await ids(1.2), [1, 2]);
  assert.deepEqual(await ids(1.1), [1]);

  const around = (await call("/zones/nearby?lat=0&lon=180&radius=1")).body;
  assert.deepEqual([around.center, around.matching_zones], [{ latitude: 0, longitude: 180 }, 2]);
  const { body: one } = await call("/zones/1");
  assert.deepEqual([one.snapshot_id, one.region, one.recorded, one.control], ["2026-12-16", "Northern", false, "none"]);
});

test("compare splits days at midnight and tells a measured zero from no data", async () => {
  const { body } = await call("/zones/compare?zone_ids=1,3,99");
  assert.deepEqual([body.window.from, body.window.to], ["2026-12-15", "2026-12-16"]);
  const [emptied, untouched] = body.zones;
  assert.equal(emptied.before.swarm, 800);
  assert.deepEqual([emptied.after.swarm, emptied.after.recorded], [0, true]);
  assert.deepEqual(emptied.activity.swarm, { net: -800, added: 0, removed: 800 });
  assert.deepEqual([untouched.after.swarm, untouched.after.recorded], [0, false]);
  assert.deepEqual(body.unknown_zone_ids, [99]);

  const repeated = (await call("/zones/compare?zone_ids=1,%201,01")).body.zones;
  assert.deepEqual(repeated.map((zone: any) => zone.activity.updates), [emptied.activity.updates]);
});

test("daily history fills quiet days and keeps each day's last state", async () => {
  const { body } = await call("/zones/1/history?from=2026-12-12&daily=true");
  assert.deepEqual(
    body.readings.map((day: any) => [day.date, day.recorded, day.swarm, day.updates]),
    [["2026-12-13", false, 0, 0], ["2026-12-14", true, 500, 1], ["2026-12-15", true, 800, 1], ["2026-12-16", true, 0, 1]],
  );
  // The window opens at the end of `from`, so the record's first day needs the day before it.
  assert.equal((await call("/zones/1/history?from=2012-07-29&to=2012-07-30")).status, 200);
  assert.equal((await call("/zones/1/history?from=2012-07-28&to=2012-07-30")).status, 400);
});

test("a player lookup ignores case, and a board compares with an earlier reading", async () => {
  const entry = (day: string, name: string, rank: number, value: number) =>
    env.DB.prepare(`INSERT INTO leaderboards VALUES ('world', '${day}', '${name.toLowerCase()}', ${rank}, '${name}', 'swarm', ${value})`);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO players VALUES ('ada', 'Ada', 1, 'swarm', 100, 'active', 'General', 5, '2026-01-01', NULL, 1, '{"Spy":true,"Patriot":false}', 1, 1), ('bo', 'Bo', 1, 'swarm', 50, 'retired', 'Private', 1, NULL, NULL, 2, '{"Spy":true,"Patriot":true}', 1, 1), ('cy', 'Cy', 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 1)`),
    entry("2026-12-05", "Ada", 1, 900),
    entry("2026-12-05", "Bo", 2, 100),
    entry("2026-12-16", "Ada", 2, 800),
    entry("2026-12-16", "Bo", 1, 950),
    entry("2026-12-16", "Cy", 3, 10),
  ]);
  const player = (await call("/players/ADA")).body;
  assert.deepEqual([player.name, player.medals_earned, player.medals, player.leaderboards], ["Ada", 1, undefined, [{ board: "world", date: "2026-12-16", rank: 2, value: 800 }]]);
  assert.equal((await call("/players/nobody")).status, 404);

  const board = (await call("/leaderboards/world?days=7&sort=value_change")).body;
  assert.deepEqual([board.date, board.compared_with], ["2026-12-16", "2026-12-05"]);
  assert.deepEqual(board.players.map((row: any) => [row.name, row.value_change, row.rank_change]), [["Bo", 850, 1], ["Ada", -100, -1], ["Cy", null, null]]);
  assert.equal((await call("/leaderboards/world?days=30")).body.error.code, "no_such_reading");
});

test("fields picks from each row, nested names included, and refuses unknown ones", async () => {
  assert.deepEqual((await call("/players/ada?fields=level,medals")).body, { level: 100, medals: { Spy: true, Patriot: false } });
  const picked = await call("/zones/compare?zone_ids=1&fields=zone_id,after.swarm,before.swarm,before.control");
  assert.deepEqual(picked.body.zones, [{ zone_id: 1, after: { swarm: 0 }, before: { swarm: 800, control: "swarm" } }]);
  assert.equal(picked.body.window.to, "2026-12-16");
  assert.equal((await call("/players/ada?fields=levle")).status, 400);
});

test("player search combines filters and refuses an unknown medal", async () => {
  const names = async (query: string) => (await call(`/players?${query}`)).body.players.map((player: any) => player.name);
  assert.deepEqual(await names("sort=medals_earned"), ["Bo", "Ada", "Cy"]);
  assert.deepEqual(await names("has_medal=spy&missing_medal=patriot"), ["Ada"]);
  assert.deepEqual(await names("faction=swarm&status=retired,active&max_level=60"), ["Bo"]);
  assert.equal((await call("/players?has_medal=spi")).status, 400);
});

test("filters and sorting choose which zones make the 100, and all=true returns the rest", async () => {
  const crowd = Array.from({ length: 150 }, (_, i) => 1000 + i);
  await env.DB.batch(
    crowd.flatMap((id) => {
      const swarm = id - 900;
      const at = seconds("2026-12-16T10:00:00Z");
      return [
        `INSERT INTO zones VALUES (${id}, 'Crowd', 1, NULL, 1, NULL, 60, 60, 60, 2, 0, ${swarm}, 0, NULL, ${at})`,
        `INSERT INTO events VALUES (${id}, ${seconds("2026-12-10T10:00:00Z")}, 2, 0, 500, 0, NULL), (${id}, ${at}, 2, 0, ${swarm}, 0, NULL)`,
      ].map((sql) => env.DB.prepare(sql));
    }),
  );
  const search = "/zones/1000/nearby?radius=1&control=swarm&lost=swarm&days=3&sort=swarm_lost";
  const top = (await call(search)).body;
  assert.deepEqual([top.matching_zones, top.returned_zones], [150, 100]);
  assert.deepEqual([top.zones[0].zone_id, top.zones[0].activity.swarm.net], [1000, -400]);
  assert.equal((await call(`${search}&all=true`)).body.returned_zones, 150);
  assert.equal((await call("/zones/1000/nearby?radius=1&gained=swarm&days=3")).body.matching_zones, 0);
  assert.equal((await call("/zones/1000/nearby?radius=1&lost=swarm")).status, 400);

  const area = (await call("/zones/1000/nearby/history?radius=1&days=3")).body;
  const now = crowd.reduce((sum, id) => sum + id - 900, 0);
  assert.equal(top.totals.swarm, now);
  assert.deepEqual(area.readings.map((day: any) => day.swarm), [75_000, 75_000, now]);

  // Down 100 and back up 150 is a gain, not a loss, but it is a change.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO events VALUES (1149, ${seconds("2026-12-16T12:00:00Z")}, 2, 0, 100, 0, NULL), (1149, ${seconds("2026-12-16T13:00:00Z")}, 2, 0, 650, 0, NULL)`),
  ]);
  const matches = async (filter: string) => (await call(`/zones/1000/nearby?radius=1&days=3&${filter}`)).body.matching_zones;
  assert.deepEqual([await matches("lost=swarm"), await matches("gained=swarm"), await matches("changed=swarm")], [149, 1, 150]);
  assert.deepEqual([await matches("lost=any"), await matches("lost=legion,swarm")], [149, 0]);
});

test("held looks back over the window while has looks at the zone now", async () => {
  const at = seconds("2026-12-16T08:00:00Z");
  await env.DB.batch([
    // Swarm until Legion took it in the window; Legion throughout, with Faceless in it.
    env.DB.prepare(`INSERT INTO zones VALUES (501, 'Taken', 1, NULL, 1, NULL, -30, -30, -30, 1, 70, 0, 0, NULL, ${at}), (502, 'Legion', 1, NULL, 1, NULL, -30, -30, -30, 1, 5, 0, 9, NULL, ${at})`),
    env.DB.prepare(`INSERT INTO events VALUES (501, ${seconds("2026-12-01T08:00:00Z")}, 2, 0, 40, 0, NULL), (501, ${at}, 1, 70, 0, 0, NULL), (502, ${at}, 1, 5, 0, 9, NULL)`),
  ]);
  const ids = async (filter: string) =>
    (await call(`/zones/501/nearby?radius=1&days=7&${filter}`)).body.zones.map((zone: any) => zone.zone_id);
  assert.deepEqual(await ids("held=swarm&has=non_swarm"), [501]);
  assert.deepEqual(await ids("held=legion&sort=non_legion"), [502, 501]);

  // 501 gained Legion bots and lost its Swarm ones; 503 has no update in the window and counts as zero, between them.
  await env.DB.prepare(`INSERT INTO zones VALUES (503, 'Quiet', 1, NULL, 1, NULL, -30, -30, -30, 0, 0, 0, 0, NULL, NULL)`).run();
  assert.deepEqual(await ids("sort=legion_gained"), [501, 502, 503]);
  assert.deepEqual(await ids("sort=swarm_gained"), [502, 503, 501]);
  assert.equal((await call(`/zones/501/nearby?radius=1&days=7&changed=${Array(120).fill("any").join(",")}`)).status, 200);
});

test("atlantis counts zones held, compares readings and thins a history", async () => {
  const reading = (at: string, zone: string, legion: number, swarm: number) =>
    env.DB.prepare(`INSERT INTO atlantis_readings VALUES ('2026-12', ${seconds(at)}, '${zone}', ${legion}, ${swarm}, 0)`);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO atlantis_tournaments VALUES ('2026-12', ${seconds("2026-12-06T00:00:00Z")}, 1, 4, 'swarm')`),
    env.DB.prepare("INSERT INTO atlantis_zones VALUES ('2026-12', 'Prime', 'Atlantis Prime', 0), ('2026-12', 'Legion 1', 'Someone', 0)"),
    reading("2026-12-05T10:00:00Z", "Prime", 50, 10),
    reading("2026-12-05T10:00:00Z", "Legion 1", 0, 0),
    reading("2026-12-05T10:50:00Z", "Prime", 40, 30),
    reading("2026-12-05T10:50:00Z", "Legion 1", 5, 0),
    reading("2026-12-05T11:00:00Z", "Prime", 20, 90),
    reading("2026-12-05T11:00:00Z", "Legion 1", 5, 0),
  ]);
  const latest = (await call("/atlantis")).body;
  assert.deepEqual([latest.running, latest.zones_held], [false, { swarm: 1, faceless: 0, legion: 1, none: 0 }]);
  assert.deepEqual(latest.zones[0].change, { swarm: 60, faceless: 0, legion: -20 });
  assert.equal((await call("/atlantis?minutes=60")).body.zones[0].change.swarm, 80);

  const hourly = (await call("/atlantis/history?every=60&zone=prime")).body.readings;
  assert.deepEqual(hourly.map((row: any) => [row.observed_at, row.swarm, row.change?.swarm]), [["2026-12-05T10:50:00Z", 30, undefined], ["2026-12-05T11:00:00Z", 90, 60]]);
  assert.equal((await call("/atlantis?month=2020-01")).body.error.code, "no_such_tournament");
});

test("a repeated or misspelled parameter is refused, not ignored", async () => {
  assert.equal((await call("/zones/1/nearby?radius=1&radius=50")).status, 400);
  assert.equal((await call("/zones/compare?zone_ids=1&dayz=3")).status, 400);
});

test("nightly answers are kept until new data could land, and briefly while it is due", () => {
  const kept = (latest: string, now: string) => cacheHeaders("nightly", latest, Date.parse(now))["cloudflare-cdn-cache-control"];
  assert.equal(kept("2026-12-16", "2026-12-17T12:00:00Z"), "public, max-age=3600");
  assert.equal(kept("2026-12-16", "2026-12-18T00:30:00Z"), "public, max-age=900");
  assert.equal(kept("2026-12-16", "2026-12-18T00:50:00Z"), "public, max-age=60");
});
