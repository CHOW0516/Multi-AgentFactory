// "What if?" checks for a plan waiting for approval. Every check is read only.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { apiFetch } from "../../api/client";
import type { OrderWhatIfRequest, OrderWhatIfResult, PartOut } from "../../api/types";
import { formatDate, formatMoney, formatNumber } from "../../components/format";
import { Select } from "../../components/Select";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import "./what-if.css";

const DAY = 86_400_000;
const STOP_DAYS = [1, 2, 3, 5, 7, 14];
const SOONER_DAYS = [1, 2, 3, 5, 7];

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;

export function WhatIf({ orderId, machines, dueDate }: {
  orderId: string;
  machines: { id: string; code: string }[]; // the machines this order's plan uses
  dueDate: string | null;
}) {
  const t = useText();
  const partsQuery = useQuery({ queryKey: ["parts"], queryFn: () => apiFetch<PartOut[]>("/parts") });
  const parts = partsQuery.data ?? [];
  const [chosenMachineId, setChosenMachineId] = useState("");
  const machineId = chosenMachineId || machines[0]?.id || ""; // the machines may load after this opens
  const [stopDays, setStopDays] = useState(1);
  const [partId, setPartId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [daysSooner, setDaysSooner] = useState(1);
  const dayOptions = (choices: number[]) => choices.map((days) => (
    <option key={days} value={days}>{days === 1 ? t("1 day") : t("{count} days", { count: days })}</option>
  ));

  return (
    <section id="what-if" className="flat-well what-if" aria-label={t("What if?")} data-testid="what-if">
      <h5 className="section-title">{t("What if?")}</h5>
      <p className="small muted">
        {t("Only a test: nothing is changed or booked. Other orders keep their booked machine times.")}
        {dueDate ? ` ${t("The dashed line is the due date, {date}.", { date: formatDate(dueDate) })}` : null}
      </p>
      {machines.length > 0 ? (
        <Check orderId={orderId} newLabel={t("If it stops")} request={{ kind: "machine_stop", machine_id: machineId, days: stopDays }} testId="what-if-stop">
          <span>{t("A machine stops")}</span>
          <Select aria-label={t("Machine")} value={machineId} onChange={(event) => setChosenMachineId(event.target.value)}>
            {machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.code}</option>)}
          </Select>
          <Select aria-label={t("Days stopped")} value={stopDays} onChange={(event) => setStopDays(Number(event.target.value))}>
            {dayOptions(STOP_DAYS)}
          </Select>
        </Check>
      ) : null}
      <Check
        orderId={orderId}
        newLabel={t("After the rush order")}
        request={partId && Number(quantity) > 0 ? { kind: "rush_order", part_id: partId, quantity } : null}
        testId="what-if-rush"
      >
        <span>{t("A rush order goes first")}</span>
        <Select aria-label={t("Part")} value={partId} alwaysSearchable onChange={(event) => setPartId(event.target.value)}>
          <option value="">{t("Choose a part")}</option>
          {parts.map((part) => <option key={part.id} value={part.id}>{part.part_number} {part.revision}</option>)}
        </Select>
        <input
          type="number" min="1" step="any" aria-label={t("Quantity")} placeholder={t("Quantity")}
          value={quantity} onChange={(event) => setQuantity(event.target.value)}
        />
      </Check>
      <Check orderId={orderId} newLabel={t("With overtime")} request={{ kind: "overtime", days_sooner: daysSooner }} testId="what-if-overtime">
        <span>{t("Use overtime to finish sooner by")}</span>
        <Select aria-label={t("Days sooner")} value={daysSooner} onChange={(event) => setDaysSooner(Number(event.target.value))}>
          {dayOptions(SOONER_DAYS)}
        </Select>
      </Check>
    </section>
  );
}

function Check({ orderId, newLabel, request, testId, children }: {
  orderId: string; newLabel: string; request: OrderWhatIfRequest | null; testId: string; children: ReactNode;
}) {
  const t = useText();
  const check = useMutation({
    mutationFn: (body: OrderWhatIfRequest) =>
      apiFetch<OrderWhatIfResult>(`/orders/${orderId}/what-if`, { method: "POST", body }),
  });
  // An answer belongs to the choices it was made with: hide it as soon as one of them changes.
  const current = JSON.stringify(check.variables) === JSON.stringify(request);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (request && !check.isPending) check.mutate(request);
  };
  return (
    <form className="what-if-check" onSubmit={submit} data-testid={testId}>
      <div className="what-if-question">
        {children}
        <button type="submit" className="button button-small" disabled={!request || check.isPending}>
          {t(check.isPending ? "Checking…" : "Check")}
        </button>
      </div>
      <div role="status">
        {current && check.data ? <Answer result={check.data} newLabel={newLabel} overtime={request?.kind === "overtime"} /> : null}
      </div>
      {current && check.isError ? <p className="error-text" role="alert">{errorText(check.error)}</p> : null}
    </form>
  );
}

function Answer({ result, newLabel, overtime }: { result: OrderWhatIfResult; newLabel: string; overtime: boolean }) {
  const t = useText();
  const { plan_finish_date: planned, new_finish_date: finish, due_date: due } = result;
  if (!finish) {
    return (
      <p className="small">
        <span className="badge badge-warn">{t(result.out_of_time ? "No answer in time" : "Not possible")}</span>{" "}
        {t(result.out_of_time
          ? "The planner ran out of time. Try again or choose fewer days."
          : overtime ? "Overtime cannot finish it that early." : "No plan could be found for this case.")}
      </p>
    );
  }
  const daysLate = due ? dayNumber(finish) - dayNumber(due) : 0;
  const days = [planned, finish, ...(due ? [due] : [])].map(dayNumber);
  const start = Math.min(dayNumber(new Date().toISOString().slice(0, 10)), ...days) - 1;
  const span = Math.max(...days) - start;
  const position = (date: string) => `${((dayNumber(date) - start) / span) * 100}%`;
  const bar = (label: string, date: string, tone?: string) => (
    <>
      <dt>{label}</dt>
      <dd>
        <span className="what-if-track">
          <span className="plan-bar" data-tone={tone} style={{ width: position(date) }} />
          {due ? <span className="what-if-due" style={{ left: position(due) }} /> : null}
        </span>
        <b>{formatDate(date)}</b>
      </dd>
    </>
  );
  return (
    <>
      {due ? (
        <span className={`badge ${daysLate > 0 ? "badge-problem" : "badge-ok"}`}>
          {daysLate <= 0 ? t("Still on time") : daysLate === 1 ? t("1 day late") : t("{count} days late", { count: daysLate })}
        </span>
      ) : null}
      <dl>
        {bar(t("Plan now"), planned)}
        {bar(newLabel, finish, daysLate > 0 ? "late" : "same")}
      </dl>
      {overtime || Number(result.overtime_hours) > 0 ? (
        <p className="small muted">
          {t("Overtime: {hours} hours.", { hours: formatNumber(result.overtime_hours, 1) })}{" "}
          {result.overtime_cost !== null
            ? t("Cost: {cost}.", { cost: formatMoney(result.overtime_cost) })
            : t("Set an overtime rate in Settings to see the cost.")}
        </p>
      ) : null}
    </>
  );
}
