-- Grain: one row per player per board per collection date.
select
    board,
    date,
    rank,
    player_name,
    lower(player_name) as player_key,
    faction,
    value
from {{ source('raw', 'leaderboard_entries') }}
