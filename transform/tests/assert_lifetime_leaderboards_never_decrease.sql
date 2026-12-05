{{ config(severity='warn') }}
-- Lifetime counters only grow, so a drop between collections points at a misidentified column (a decoy offset copy) or a renamed player taking an old name. world and zone_leads are current levels and are left out.
select board, player_key, date, value, previous_value
from (
    select *, lag(value) over (partition by board, player_key order by date) as previous_value
    from {{ ref('stg_leaderboard_entries') }}
    where board in ('bot_kills', 'captures', 'harvest', 'recruit', 'ordnance')
)
where value < previous_value
