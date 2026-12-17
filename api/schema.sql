-- The API's D1 database. Rebuildable from data/raw by `znhstry api-db`, so it is never the only copy.
-- Every timestamp is whole unix seconds, UTC. `control` is QONQR's code: 0 none, 1 legion, 2 swarm, 3 faceless.
DROP TABLE IF EXISTS snapshots;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS zones;

-- State columns are the zone's last event through the newest snapshot; updated_at is null when it has none.
CREATE TABLE zones (
  zone_id INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  country_id INTEGER NOT NULL,
  region_id INTEGER NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  lat_band INTEGER NOT NULL,
  control INTEGER NOT NULL,
  legion INTEGER NOT NULL,
  swarm INTEGER NOT NULL,
  faceless INTEGER NOT NULL,
  captured_at INTEGER,
  updated_at INTEGER
);

-- Latitude as whole-degree bands compared by equality, because SQLite stops using an index after its first range column.
CREATE INDEX zones_by_place ON zones (lat_band, longitude);

CREATE TABLE events (
  zone_id INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  control INTEGER NOT NULL,
  legion INTEGER NOT NULL,
  swarm INTEGER NOT NULL,
  faceless INTEGER NOT NULL,
  captured_at INTEGER,
  PRIMARY KEY (zone_id, observed_at)
) WITHOUT ROWID;

-- One row per complete UTC day. Written last: a day is queryable only once its row exists.
CREATE TABLE snapshots (
  day TEXT PRIMARY KEY,
  zone_updates INTEGER NOT NULL,
  partial INTEGER NOT NULL,
  last_update_at INTEGER NOT NULL,
  loaded_at INTEGER NOT NULL
) WITHOUT ROWID;
