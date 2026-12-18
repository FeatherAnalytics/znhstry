-- The API's D1 database. Rebuildable from data/raw by `znhstry api-db`, so it is never the only copy.
-- Every timestamp is whole unix seconds, UTC. `control` is QONQR's code: 0 none, 1 legion, 2 swarm, 3 faceless.
DROP TABLE IF EXISTS snapshots;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS zones;
DROP TABLE IF EXISTS players;
DROP TABLE IF EXISTS leaderboards;
DROP TABLE IF EXISTS atlantis_tournaments;
DROP TABLE IF EXISTS atlantis_zones;
DROP TABLE IF EXISTS atlantis_readings;

-- State columns are the zone's last event through the newest snapshot; updated_at is null when it has none.
-- country and region are null for an ID the lookups do not name yet.
CREATE TABLE zones (
  zone_id INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  country_id INTEGER NOT NULL,
  country TEXT,
  region_id INTEGER NOT NULL,
  region TEXT,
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

-- One row per complete UTC day. Written last, after everything else a night brings: a day counts as loaded,
-- and answers are cached until the next night, once its row exists.
CREATE TABLE snapshots (
  day TEXT PRIMARY KEY,
  zone_updates INTEGER NOT NULL,
  last_update_at INTEGER NOT NULL,
  loaded_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Keyed by lowercase name. Profile columns are null for a name whose profile QONQR has never shown us.
-- profile_fetched_at is when they were read; a later check that found no profile moves only last_checked_at.
CREATE TABLE players (
  player_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  found INTEGER NOT NULL,
  faction TEXT,
  level INTEGER,
  status TEXT,
  current_rank TEXT,
  rank_points INTEGER,
  current_rank_achieved_on TEXT,
  start_date TEXT,
  medals_earned INTEGER,
  medals TEXT,
  profile_fetched_at INTEGER,
  last_checked_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Every stored reading of the seven top-level boards. `day` is the day it was read.
CREATE TABLE leaderboards (
  board TEXT NOT NULL,
  day TEXT NOT NULL,
  player_key TEXT NOT NULL,
  rank INTEGER NOT NULL,
  name TEXT NOT NULL,
  faction TEXT NOT NULL,
  value INTEGER NOT NULL,
  PRIMARY KEY (board, day, player_key)
) WITHOUT ROWID;

-- `month` is YYYY-MM throughout: one tournament a month, opening at 00:00 on the 1st.
CREATE TABLE atlantis_tournaments (
  month TEXT PRIMARY KEY,
  ends_at INTEGER NOT NULL,
  stacking_days INTEGER NOT NULL,
  battle_days INTEGER NOT NULL,
  winner TEXT
) WITHOUT ROWID;

-- `zone` is the position, such as Prime or Legion 1. `name` is what the site called it that month.
CREATE TABLE atlantis_zones (
  month TEXT NOT NULL,
  zone TEXT NOT NULL,
  name TEXT NOT NULL,
  cubes_allowed INTEGER NOT NULL,
  PRIMARY KEY (month, zone)
) WITHOUT ROWID;

-- Nineteen rows per reading: every five minutes of a tournament since December 2026, less often before.
CREATE TABLE atlantis_readings (
  month TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  zone TEXT NOT NULL,
  legion INTEGER NOT NULL,
  swarm INTEGER NOT NULL,
  faceless INTEGER NOT NULL,
  PRIMARY KEY (month, zone, observed_at)
) WITHOUT ROWID;
