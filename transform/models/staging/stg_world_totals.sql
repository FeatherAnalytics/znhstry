-- Grain: one row per weekly collection.
select date, total_zones, uncaptured_pct
from {{ source('raw', 'world_totals') }}
