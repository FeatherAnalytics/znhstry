-- Grain: one row per collection date.
select
    *,
    date = max(date) over () as most_recent
from {{ ref('stg_world_totals') }}
