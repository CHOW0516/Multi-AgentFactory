"""Construct, compare, and explain feasible schedules before persistence."""

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from time import monotonic
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from app.agents.planning.calendar import DAY, Window, calendar, utc
from app.agents.planning.energy import Tariff, energy_use, heavy_peak_blocks, placements_in_peak
from app.agents.planning.solver import Job, Placement, Solution, solve_schedule
from app.models import Machine, Order, ScheduleSlot, Shift

HOUR = Decimal(3600)
# Reasons for having no plan. orchestrator/no_plan.py turns them into a cause and a fix for people.
NO_LEAD_TIME = "a material shortage has no supplier lead time"
NO_WORK_LEFT = "no unstarted locked work remains to reschedule"
# Giving up more spare time than this for cheaper electricity is a choice for a person, so it is never recommended.
MAX_DAYS_LATER_TO_SAVE = 1
OUT_OF_TIME = "the solver reached its time limit"


@dataclass
class InterruptedJob:
    """A started job of the target order that its machine cannot finish as planned."""

    slot: ScheduleSlot
    machine_code: str
    finished: int | None  # pieces made so far, None when nobody reported a count

    def rest(self) -> ScheduleSlot:
        """The unfinished pieces as work to plan again. Never saved."""
        quantity = self.slot.quantity - (self.finished or 0)
        planned_time = self.slot.end_at - self.slot.start_at
        return ScheduleSlot(
            id=uuid4(), order_id=self.slot.order_id, machine_id=self.slot.machine_id,
            routing_step=self.slot.routing_step, quantity=quantity, status="locked",
            start_at=self.slot.start_at,
            end_at=self.slot.start_at + planned_time * float(quantity / self.slot.quantity),
        )

    def sentence(self) -> str:
        total = f"{self.slot.quantity.normalize():f}"
        if self.finished is None:
            return (f"{self.machine_code} stopped during step {self.slot.routing_step} and no count was reported, "
                    f"so this plan makes all {total} pieces of that job again.")
        rest = f"{(self.slot.quantity - self.finished).normalize():f}"
        return (f"{self.machine_code} stopped during step {self.slot.routing_step} with {self.finished} of {total} "
                f"pieces finished, so this plan makes the other {rest}.")


@dataclass
class Scenario:
    zone: ZoneInfo
    now: datetime
    due_date: date | None
    ready_date: date
    machines: list[Machine]
    shifts: list[Shift]
    holidays: set[date]
    maintenance: dict[UUID, list[Window]]
    locked: list[ScheduleSlot]
    jobs: list[Job]
    config: dict[str, float]
    orders: dict[UUID, Order]
    replaces: list[ScheduleSlot]
    remaining: list[ScheduleSlot] | None = None
    interrupted: list["InterruptedJob"] = field(default_factory=list)
    target: Order | None = None
    late_until: datetime | None = None  # the target's running job is late and ends at this time
    performance_profiles: dict[tuple[UUID, UUID | None], object] | None = None
    extra_blocked: dict[UUID, list[Window]] | None = None
    solver_workers: int = 1

    def finish_date(self, end: datetime) -> date:
        return (end + timedelta(hours=self.config["qc_buffer_hours"])).astimezone(
            self.zone
        ).date() + timedelta(days=self.config["shipping_buffer_days"])

    @property
    def tariff(self) -> Tariff:
        return Tariff.from_config(self.config, self.zone, self.holidays)

    def due_cutoff(self) -> datetime | None:
        return None if self.due_date is None else self.cutoff_for(self.due_date)

    def cutoff_for(self, day: date) -> datetime:
        shipping_day = day + DAY - timedelta(days=self.config["shipping_buffer_days"])
        return utc(shipping_day, time.min, self.zone) - timedelta(
            hours=self.config["qc_buffer_hours"], seconds=1
        )

    def blocked(self, omit: set[UUID] | frozenset[UUID] = frozenset()) -> dict[UUID, list[Window]]:
        blocks = defaultdict(
            list, {machine_id: list(windows) for machine_id, windows in self.maintenance.items()}
        )
        for machine_id, windows in (self.extra_blocked or {}).items():
            blocks[machine_id].extend(windows)
        for slot in self.locked:
            if slot.id not in omit:
                blocks[slot.machine_id].append((slot.start_at, slot.end_at))
        return dict(blocks)

    @property
    def ready(self) -> datetime:
        active_until = self.now
        if self.remaining is not None and self.target:
            active_until = max(
                (slot.end_at for slot in self.locked if slot.order_id == self.target.id),
                default=self.now,
            )
        if self.late_until is not None:
            active_until = max(active_until, self.late_until)
        return max(self.now, active_until, utc(self.ready_date, time.min, self.zone))

    def horizon(self) -> datetime:
        now_day = self.now.astimezone(self.zone).date()
        ready_gap = (self.ready_date - now_day).days
        due_gap = (self.due_date - now_day).days if self.due_date else 0
        run_seconds = sum(
            step.setup_minutes * 60 + step.cycle_seconds_per_part * job.quantity
            for job in self.jobs
            for step in job.steps
        )
        if self.remaining is not None:
            run_seconds = sum((slot.end_at - slot.start_at).total_seconds() for slot in self.remaining)
        run_days = min(365, int(run_seconds / 21600) * 2)
        last_lock = max((slot.end_at for slot in self.locked), default=self.now)
        last_exclusion = max(
            (
                end
                for windows in self.maintenance.values()
                for _, end in windows
                if end != datetime.max.replace(tzinfo=UTC)
            ),
            default=self.now,
        )
        busy_gap = min(366, max((last_lock - self.now).days, (last_exclusion - self.now).days))
        days = min(730, max(28, ready_gap + run_days + 28, due_gap + 14, busy_gap + run_days + 14))
        return utc(now_day + days * DAY, time.min, self.zone)


@dataclass
class Candidate:
    kind: str
    placements: list[Placement]
    finish: datetime
    finish_date: date
    first_quantity: Decimal | None
    first_finish: date | None
    overtime_seconds: Decimal
    extra_cost: Decimal
    load: dict[str, float]
    impacted: list[dict]
    optimal: bool
    recommended: bool = False
    energy_kwh: Decimal | None = None
    energy_cost: Decimal | None = None
    days_later: int = 0  # cheaper_energy only: finishes this many days after the normal plan
    energy_saving: Decimal | None = None  # cheaper_energy only: saved compared with the normal plan
    energy_confirmed: bool = False  # the rates and machine kW behind the electricity cost are real
    adaptive_notes: list[str] | None = None

    @property
    def total_cost(self) -> Decimal:
        return self.extra_cost + (self.energy_cost or 0)

    @property
    def ranking_cost(self) -> Decimal:
        """The cost used to choose a plan. Electricity counts only when its figures are confirmed."""
        return self.total_cost if self.energy_confirmed else self.extra_cost


def slot_snapshot(slot: ScheduleSlot) -> dict[str, str]:
    return {
        "id": str(slot.id),
        "machine_id": str(slot.machine_id),
        "quantity": str(slot.quantity),
        "start_at": slot.start_at.astimezone(UTC).isoformat(),
        "end_at": slot.end_at.astimezone(UTC).isoformat(),
    }


def impacted_orders(scenario: Scenario, solution: Solution, originals: list[ScheduleSlot]) -> list[dict]:
    by_source: dict[UUID, list[Placement]] = defaultdict(list)
    by_order: dict[UUID, list[ScheduleSlot]] = defaultdict(list)
    for placement in solution.placements:
        if placement.source_id is not None:
            by_source[placement.source_id].append(placement)
    for slot in originals:
        by_order[slot.order_id].append(slot)
    impacted = []
    for order_id, slots in by_order.items():
        changed = any(
            len(by_source[slot.id]) != 1
            or (by_source[slot.id][0].start, by_source[slot.id][0].end) != (slot.start_at, slot.end_at)
            for slot in slots
        )
        if not changed:
            continue
        order = scenario.orders[order_id]
        new_end = max(placement.end for slot in slots for placement in by_source[slot.id])
        old_finish = scenario.finish_date(max(slot.end_at for slot in slots))
        new_finish = scenario.finish_date(new_end)
        impacted.append(
            {
                "order_id": str(order_id),
                "order_number": order.order_number,
                "old_finish": old_finish.isoformat(),
                "new_finish": new_finish.isoformat(),
                "still_meets_due_date": order.due_date is None or new_finish <= order.due_date,
                "source_slots": [slot_snapshot(slot) for slot in slots],
            }
        )
    return impacted


def make_candidate(
    scenario: Scenario,
    kind: str,
    solution: Solution,
    regular: list[Window],
    optimal: bool,
    originals: list[ScheduleSlot],
) -> Candidate:
    impacted = impacted_orders(scenario, solution, originals) if originals else []
    moved_ids = {UUID(item["id"]) for impact in impacted for item in impact["source_slots"]}
    placements = [
        slot for slot in solution.placements if slot.source_id is None or slot.source_id in moved_ids
    ]
    target_slots = [slot for slot in placements if slot.source_id is None]
    end = max(slot.end for slot in target_slots)
    overtime = sum(
        (Decimal(int((slot.end - slot.start).total_seconds())) for slot in placements if slot.overtime),
        Decimal(0),
    )
    cost = (overtime / HOUR * Decimal(str(scenario.config["overtime_rate_per_hour"]))).quantize(
        Decimal("0.01")
    )
    regular_seconds = sum(
        max(0.0, (min(end, right) - left).total_seconds()) for left, right in regular if left < end
    )
    totals: dict[UUID, float] = defaultdict(float)
    overtime_by_machine: dict[UUID, float] = defaultdict(float)
    for slot in target_slots:
        seconds = (slot.end - slot.start).total_seconds()
        totals[slot.machine_id] += seconds
        if slot.overtime:
            overtime_by_machine[slot.machine_id] += seconds
    load = {
        machine.code: round(100 * totals[machine.id] / (regular_seconds + overtime_by_machine[machine.id]), 2)
        for machine in scenario.machines
        if totals[machine.id]
    }
    energy = energy_use(
        scenario.tariff,
        {machine.id: machine for machine in scenario.machines},
        [(slot.machine_id, slot.start, slot.end) for slot in target_slots],
    )
    adaptive_notes: list[str] = []
    if scenario.performance_profiles and scenario.config.get("adaptive_scheduling_enabled", 1) >= 1:
        by_id = {machine.id: machine for machine in scenario.machines}
        seen_machines: set[UUID] = set()
        for slot in target_slots:
            if slot.machine_id in seen_machines:
                continue
            prof = scenario.performance_profiles.get((slot.machine_id, None))
            if prof is not None and getattr(prof, "sample_count", 0) > 0:
                ratio_pct = round((float(prof.speed_ratio) - 1.0) * 100)
                setup_min = round(float(prof.setup_overrun_minutes))
                if abs(ratio_pct) >= 3 or setup_min >= 2:
                    code = by_id[slot.machine_id].code if slot.machine_id in by_id else str(slot.machine_id)
                    bits = []
                    if abs(ratio_pct) >= 3:
                        bits.append(f"{ratio_pct:+d}% cycle speed")
                    if setup_min >= 2:
                        bits.append(f"+{setup_min}m setup")
                    adaptive_notes.append(f"{code} ({', '.join(bits)})")
                    seen_machines.add(slot.machine_id)
    return Candidate(
        kind,
        placements,
        end,
        scenario.finish_date(end),
        solution.first_quantity,
        scenario.finish_date(solution.first_finish) if solution.first_finish else None,
        overtime,
        cost,
        load,
        impacted,
        optimal,
        energy_kwh=energy.kwh if energy else None,
        energy_cost=energy.cost if energy else None,
        energy_confirmed=scenario.tariff.figures_confirmed,
        adaptive_notes=adaptive_notes or None,
    )


def move_candidates(scenario: Scenario) -> list[list[ScheduleSlot]]:
    target = scenario.target
    if target is None:
        return []
    rows: dict[UUID, list[ScheduleSlot]] = defaultdict(list)
    for slot in scenario.locked:
        if slot.status == "locked" and slot.start_at > scenario.now:
            rows[slot.order_id].append(slot)
    target_rank = (target.priority, target.due_date or date.max)
    eligible = [
        order
        for order_id in rows
        if (order := scenario.orders.get(order_id)) is not None
        and (order.priority, order.due_date or date.max) > target_rank
        and order.status not in {"COMPLETED", "CANCELLED", "IN_PRODUCTION"}
    ]
    eligible.sort(key=lambda order: (order.due_date or date.max, order.priority, order.id), reverse=True)
    return [rows[order.id] for order in eligible]


def propose(
    scenario: Scenario, *, what_if: bool = False, allow_moves: bool = True, allow_split: bool = True
) -> tuple[list[Candidate], dict[str, str]]:
    if scenario.ready_date == date.max:
        return [], {"all": NO_LEAD_TIME}
    if scenario.remaining == []:
        return [], {"all": NO_WORK_LEFT}
    if scenario.remaining is None and (not scenario.jobs or any(not job.steps for job in scenario.jobs)):
        return [], {"all": "one or more parts have no routing"}
    time_limit = scenario.config["planning_solver_time_limit_seconds"]
    if time_limit <= 0:
        return [], {"all": "the configured solver time limit is zero"}
    horizon = scenario.horizon()
    regular, extra = calendar(scenario.now, horizon, scenario.zone, scenario.shifts, scenario.holidays)
    due = scenario.due_cutoff()
    options, reasons = [], {}
    move_sets = move_candidates(scenario) if allow_moves and not what_if else []
    tariff = scenario.tariff
    energy_blocks = heavy_peak_blocks(tariff, scenario.machines, scenario.now, horizon)
    try_energy = not what_if and due is not None and tariff.peak_saves_money and bool(energy_blocks)
    end_at = monotonic() + time_limit
    runs = 1 if what_if else 3 + bool(move_sets) + try_energy
    budget = time_limit / runs

    def attempt(
        kind: str, *, cutoff=None, split=False, overtime=False, moved=None, limit=budget, peak_blocks=None
    ):
        moved = moved or []
        blocked = scenario.blocked({slot.id for slot in moved})
        for machine_id, windows in (peak_blocks or {}).items():
            blocked[machine_id] = blocked.get(machine_id, []) + windows
        available_time = min(end_at - monotonic(), limit)
        if available_time <= 0:
            reasons[kind] = OUT_OF_TIME
            return None
        adaptive_profiles = (
            scenario.performance_profiles
            if scenario.config.get("adaptive_scheduling_enabled", 1) >= 1
            else None
        )
        solution, complete = solve_schedule(
            origin=scenario.now,
            horizon=horizon,
            machines=scenario.machines,
            regular=regular,
            extra=extra,
            blocked=blocked,
            jobs=scenario.jobs,
            ready=scenario.ready,
            due=cutoff,
            split=split,
            overtime=overtime,
            relocate=moved,
            remaining=scenario.remaining,
            time_limit=available_time,
            performance_profiles=adaptive_profiles,
            human_buffer_enabled=bool(scenario.config.get("human_buffer_enabled", 1) >= 1),
            workers=scenario.solver_workers,
        )
        if solution is None:
            reasons[kind] = (
                "no feasible schedule was found in the planning window"
                if complete
                else f"{OUT_OF_TIME} before establishing feasibility"
            )
            return None
        reasons.pop(kind, None)
        candidate = make_candidate(scenario, kind, solution, regular, complete, moved)
        if not moved or candidate.impacted:
            options.append(candidate)
            return candidate
        reasons[kind] = "no lower-priority order needed to move"
        return None

    delay = attempt("delay")
    if what_if:
        return options, reasons
    on_time = delay and scenario.due_date and delay.finish_date <= scenario.due_date
    if on_time:
        options.insert(
            0,
            make_candidate(scenario, "as_requested", Solution(delay.placements), regular, delay.optimal, []),
        )
    else:
        reasons["as_requested"] = (
            "the regular schedule finishes after the due date"
            if delay and delay.optimal
            else "a regular schedule that meets the due date could not be established"
        )
    if due is not None and delay and not on_time and due <= scenario.now:
        # Already past its due date: nothing can be on time, so look for overtime, a split or moving
        # other orders that finishes at least a day sooner than the normal plan.
        due = scenario.cutoff_for(delay.finish_date - DAY)
        reasons["past_due"] = "the due date has already passed; the other choices aim to finish at least a day sooner"
    if scenario.remaining is not None:
        reasons["split"] = "started orders keep their previously planned batch quantities"
    elif due is not None and not on_time and allow_split:
        attempt("split", cutoff=due, split=True)
    else:
        reasons["split"] = "a split requires a due date and a remaining quantity that cannot ship together"
    if on_time:
        # The overtime model requires at least one second outside the shift.
        # For an already feasible deadline this can manufacture a zero-cost
        # one-second setup fragment and win the earliest-finish tie break.
        reasons["overtime"] = "the normal shift already meets the due date"
    elif due is not None:
        attempt("overtime", cutoff=due, overtime=True)
    else:
        reasons["overtime"] = "an overtime option requires a due date"
    if due is None or on_time or not move_sets:
        reasons["move_other_order"] = "there is no later lower-priority work to move for an unmet due date"
    else:
        moved = []
        move_end = min(end_at, monotonic() + budget)
        for index, group in enumerate(move_sets):
            moved.extend(group)
            limit = (move_end - monotonic()) / (len(move_sets) - index)
            if attempt("move_other_order", cutoff=due, moved=moved, limit=limit):
                break
    if not try_energy:
        if tariff.enabled:
            reasons["cheaper_energy"] = (
                "it needs a due date, a peak rate above the off-peak rate, and a heavy machine"
            )
    elif not on_time:
        reasons["cheaper_energy"] = "the normal plan does not meet the due date, so there is no time to spare"
    elif not placements_in_peak(tariff, scenario.machines, delay.placements):
        reasons["cheaper_energy"] = "the normal plan already keeps heavy machines out of peak hours"
    else:
        cheaper = attempt("cheaper_energy", cutoff=due, peak_blocks=energy_blocks)
        normal_cost = delay.energy_cost or Decimal(0)
        if cheaper is not None and (
            cheaper.finish_date > scenario.due_date
            or cheaper.energy_cost is None
            or cheaper.total_cost >= delay.total_cost
        ):
            options.remove(cheaper)
            reasons["cheaper_energy"] = "keeping heavy machines out of peak hours does not save money here"
        elif cheaper is not None:
            cheaper.energy_saving = normal_cost - cheaper.energy_cost
            cheaper.days_later = (cheaper.finish_date - delay.finish_date).days
        elif reasons.get("cheaper_energy") == "no feasible schedule was found in the planning window":
            reasons["cheaper_energy"] = "there is not enough off-peak shift time before the due date"
    meets = [
        option for option in options
        if scenario.due_date and option.finish_date <= scenario.due_date and option.days_later <= MAX_DAYS_LATER_TO_SAVE
        and (option.kind != "cheaper_energy" or option.energy_confirmed)
    ]
    if meets:
        winner = min(
            meets, key=lambda option: (option.ranking_cost, option.finish, option.kind != "as_requested")
        )
    else:
        winner = delay or min(options, key=lambda item: item.finish, default=None)
    if winner is not None:
        winner.recommended = True
    return options, reasons
