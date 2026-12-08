-- Grain: one row per player per board per collection date. most_recent is per board: a board the portal failed to serve keeps its previous collection as its latest.
select
    *,
    date = max(date) over (partition by board) as most_recent
from {{ ref('stg_leaderboard_entries') }}
