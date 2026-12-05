-- Grain: one row per weekly collection.
select
    *,
    date = max(date) over () as most_recent
from {{ ref('stg_world_totals') }}
