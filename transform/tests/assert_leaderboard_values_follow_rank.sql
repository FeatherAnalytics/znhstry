-- Within one board's collection, a better (lower) rank never has a smaller value. A violation means the stored column is not the one the board is sorted by.
select board, date, rank, player_name, value
from (
    select *, lag(value) over (partition by board, date order by rank, value desc) as better_value
    from {{ ref('stg_leaderboard_entries') }}
)
where better_value < value
