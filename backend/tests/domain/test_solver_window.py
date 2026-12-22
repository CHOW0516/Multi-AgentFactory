"""The solver tries a short window first; the answer must stay the best one for the full horizon."""

import itertools
import random
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

import pytest

from app.agents.planning.solver import Job, _solve_window, solve_schedule
from app.models import Machine, Routing

ORIGIN = datetime(2027, 1, 4, tzinfo=UTC)
DAY, HOUR = timedelta(days=1), timedelta(hours=1)


def factory(seed, days=28, quantity=(5, 60)):
    pick = random.Random(seed)
    machines = [Machine(id=UUID(int=i + 1), code=f"M{i}", machine_type="AB"[i % 2]) for i in range(4)]
    jobs = [
        Job(Decimal(pick.randint(*quantity)), [
            Routing(step_number=step + 1, machine_type="AB"[step], setup_minutes=pick.randint(0, 30),
                    cycle_seconds_per_part=Decimal(pick.randint(60, 900)))
            for step in range(2)
        ])
        for _ in range(pick.randint(1, 2))
    ]
    busy = {m.id: [(ORIGIN + DAY * d, ORIGIN + DAY * d + 5 * HOUR) for d in pick.sample(range(9), 4)] for m in machines}
    return dict(
        origin=ORIGIN, horizon=ORIGIN + DAY * days, machines=machines, blocked=busy, jobs=jobs, ready=ORIGIN + HOUR,
        regular=[(ORIGIN + DAY * d, ORIGIN + DAY * d + 9 * HOUR) for d in range(days) if d % 7 < 5], extra=[],
        time_limit=20,
    )


def finish(solution):
    return max(slot.end for slot in solution.placements)


@pytest.mark.parametrize("seed", range(6))
def test_short_window_gives_the_same_finish_as_the_full_horizon(seed):
    problem = factory(seed)
    solution, proven = solve_schedule(**problem)
    full, full_proven = _solve_window(**problem)
    assert proven and full_proven
    assert finish(solution) == finish(full)


def test_work_longer_than_the_first_window_still_gets_a_plan():
    solution, _ = solve_schedule(**factory(1, days=60, quantity=(600, 700)))
    assert finish(solution) > ORIGIN + DAY * 8


def test_no_plan_before_the_due_date_is_proven():
    assert solve_schedule(**factory(1), due=ORIGIN + 2 * HOUR) == (None, True)


def test_a_long_horizon_does_not_use_up_the_time_limit():
    """Regression: 30 days, 12 machines and 4 lines returned no plan at all after 20 seconds."""
    machines = [Machine(id=UUID(int=i + 1), code=f"M{i}", machine_type="ABC"[i % 3]) for i in range(12)]
    jobs = [
        Job(Decimal(100 + 50 * line), [
            Routing(step_number=step + 1, machine_type="ABC"[step], setup_minutes=15,
                    cycle_seconds_per_part=Decimal(60 + 20 * step))
            for step in range(3)
        ])
        for line in range(4)
    ]
    blocked = {
        machine.id: [(ORIGIN + DAY * d + (1 + i % 4) * HOUR, ORIGIN + DAY * d + (3 + i % 4) * HOUR) for d in range(20)]
        for i, machine in enumerate(machines)
    }
    solution, proven = solve_schedule(
        origin=ORIGIN, horizon=ORIGIN + DAY * 30, machines=machines, blocked=blocked, jobs=jobs, ready=ORIGIN, extra=[],
        regular=[(ORIGIN + DAY * d, ORIGIN + DAY * d + 9 * HOUR) for d in range(30) if d % 7 < 5], time_limit=20,
    )
    assert proven and finish(solution) == ORIGIN + DAY * 2 + timedelta(hours=3, minutes=25)
    by_machine = sorted(solution.placements, key=lambda slot: (slot.machine_id, slot.start))
    for first, second in itertools.pairwise(by_machine):
        assert first.machine_id != second.machine_id or first.end <= second.start
