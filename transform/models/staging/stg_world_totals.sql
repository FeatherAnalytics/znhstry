-- Grain: one row per collection date.
select date, total_zones, uncaptured_pct
from {{ source('raw', 'world_totals') }}
