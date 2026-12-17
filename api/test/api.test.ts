import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import worker, { type Env } from "../src/index.ts";

const root = new URL("..", import.meta.url);
const proxy = await getPlatformProxy<Env>({ configPath: new URL("wrangler.jsonc", root).pathname, persist: false });
const env: Env = { ...proxy.env, API_KEY: "test-key" };
const seconds = (iso: string) => Date.parse(iso) / 1000;

async function call(path: string, body?: unknown, key = "test-key") {
  const request = new Request(`https://api.test/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const response = await worker.fetch(request, env);
  return { status: response.status, body: (await response.json()) as any };
}

before(async () => {
  const schema = readFileSync(new URL("schema.sql", root), "utf8").replace(/^--.*$/gm, "");
  const zone = (id: number, lat: number, lon: number) =>
    `INSERT INTO zones VALUES (${id}, 'Zone ${id}', 1, 1, ${lat}, ${lon}, ${Math.floor(lat)}, 0, 0, 0, 0, NULL, NULL)`;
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

test("a wrong key is refused", async () => {
  assert.equal((await call("/snapshots", undefined, "wrong")).status, 401);
});

test("the radius reaches across the antimeridian and stops at its edge", async () => {
  const ids = async (radius: number) =>
    (await call(`/zones/1/nearby?radius=${radius}`)).body.zones.map((zone: any) => zone.zone_id);
  assert.deepEqual(await ids(1.2), [1, 2]);
  assert.deepEqual(await ids(1.1), [1]);
});

test("compare splits days at midnight and tells a measured zero from no data", async () => {
  const { body } = await call("/zones/compare", { zone_ids: [1, 3, 99] });
  assert.deepEqual([body.from, body.to], ["2026-12-15", "2026-12-16"]);
  const [emptied, untouched] = body.zones;
  assert.equal(emptied.before.swarm, 800);
  assert.deepEqual([emptied.after.swarm, emptied.after.recorded], [0, true]);
  assert.deepEqual(emptied.activity.swarm, { net: -800, added: 0, removed: 800 });
  assert.deepEqual([untouched.after.swarm, untouched.after.recorded], [0, false]);
  assert.deepEqual(body.unknown_zone_ids, [99]);
});

test("filters and sorting choose which zones make the 100, and all=true returns the rest", async () => {
  const crowd = Array.from({ length: 150 }, (_, i) => 1000 + i);
  await env.DB.batch(
    crowd.flatMap((id) => {
      const swarm = id - 900;
      const at = seconds("2026-12-16T10:00:00Z");
      return [
        `INSERT INTO zones VALUES (${id}, 'Crowd', 1, 1, 60, 60, 60, 2, 0, ${swarm}, 0, NULL, ${at})`,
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

  // Down 100 and back up 150 is a gain, not a loss, but it is a change.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO events VALUES (1149, ${seconds("2026-12-16T12:00:00Z")}, 2, 0, 100, 0, NULL), (1149, ${seconds("2026-12-16T13:00:00Z")}, 2, 0, 650, 0, NULL)`),
  ]);
  const matches = async (filter: string) => (await call(`/zones/1000/nearby?radius=1&days=3&${filter}`)).body.matching_zones;
  assert.deepEqual([await matches("lost=swarm"), await matches("gained=swarm"), await matches("changed=swarm")], [149, 1, 150]);
  assert.deepEqual([await matches("lost=any"), await matches("lost=legion,swarm")], [149, 0]);
});
