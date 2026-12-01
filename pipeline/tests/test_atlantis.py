from datetime import datetime
from pathlib import Path

from znhstry.atlantis import _next_collection, parse_page

# The battle can be under way before the page shows "Stacking Days / Battle Days".
_PAGE_WITHOUT_SCHEDULE = """
<div class="row">
  <h1>Atlantis Leaderboard</h1>
  <table><tr class="Swarm"><td>1</td><td></td><td><a>tedly</a></td><td>1 234</td></tr></table>
</div>
"""


def test_board_is_kept_when_the_schedule_is_missing() -> None:
    page = parse_page(_PAGE_WITHOUT_SCHEDULE, datetime(2026, 10, 1, 1, 7))

    assert page.schedule is None
    assert page.leaderboard["PlayerName"].to_list() == ["tedly"]
    assert page.tournament.is_empty()


def test_next_collection_is_the_next_boundary_not_five_minutes_on() -> None:
    # The Worker ticks at :02, :07, ...; observed_at + 5m would land after the next tick.
    assert _next_collection(datetime(2026, 12, 1, 0, 2, 40)) == datetime(2026, 12, 1, 0, 5)
    assert _next_collection(datetime(2026, 12, 1, 23, 57, 10)) == datetime(2026, 12, 2, 0, 0)


def test_player_named_zones_take_their_faction_from_last_months_board() -> None:
    # December 2026 had no "L "/"S "/"F " formation zone, so until the previous board was
    # consulted every run wrote no zones and the month never reached the site.
    fixture = Path(__file__).parent / "fixtures" / "atlantis_2026_12_player_named_zones.html"
    november = {"tedly": {"Swarm"}, "sethowar": {"Swarm"}, "a1elec": {"Swarm"}}
    november |= {name: {"Legion"} for name in ("bluebell4422", "rogerio16", "vovin")}
    november |= {name: {"Faceless"} for name in ("kerik", "shadow69", "klnspl")}

    page = parse_page(
        fixture.read_text(encoding="utf-8"), datetime(2026, 12, 1, 2, 15), previous_board=november
    )

    assert page.zones["Zone"].to_list()[1::6] == ["Swarm 1", "Legion 1", "Faceless 1"]
