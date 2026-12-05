-- Grain: one row per player per board per weekly collection. most_recent is per board: a board skipped one week keeps its previous collection as its latest.
select
    *,
    date = max(date) over (partition by board) as most_recent
from {{ ref('stg_leaderboard_entries') }}
