// Fixed sentences the server and the agents write in English, shown in the chosen language.
// Every sentence here has a row in i18n/messages.tsv. A sentence that is not here stays as the server wrote it.
import { ApiError } from "../api/client";
import { translate, useLocale } from "../i18n/locale";
import { formatDate, stateLabel } from "./format";

const SENTENCES = [
  // Stock warnings and task states (orchestrator/progress.py)
  "{material}: short {quantity}.",
  "{material}: arrival date unknown.",
  "{material}: {quantity} on the way, expected {date}.",
  "Send the purchase for {materials} to the supplier and enter its arrival date. Then this plan can be approved.",
  "Send the purchase for {materials} to the supplier and enter its arrival date before approving.",
  "The material is now expected on {date}. The last plan used {planned}.",
  "The material is now expected on {date}, after the booked start on {start}.",
  "Material for this order is short now, so the plan must wait for it.",
  "The material has arrived, so this plan can start earlier.",
  "{material}: stock is sufficient but not fully reserved.",
  "{material}: stock is negative ({stock}).",
  "{material}: no stock count is recorded.",
  "{material}: last stock count is older than {days} days.",
  "{task} failed after {count} attempts.",
  "{task} failed.",
  "{setting} must be between {low} and {high}",
  "Too many failed logins. Try again in {minutes} minute(s).",
  "Reason: {reason}.",
  "Required materials are no longer fully available.",
  "In production · no counts recorded",
  "Step {step}: {made} / {quantity}",
  "the due date has already passed; the other choices aim to finish at least a day sooner",
  "one or more parts have no routing",
  "The tentative schedule starts in the past.",
  "Material prices changed. Recalculate the margin before approval.",
  "Schedule slot {slot} changed before it could be replaced.",
  "This order acquired new locked work after this plan was prepared.",
  "Calendar changed for machine {machine}.",
  "Machine {machine} is unavailable during a proposed slot.",
  "Another order took a proposed slot on machine {machine}.",
  "The selected plan option was not found.",
  "{task}. Background processing; no decision is needed.",
  "{task}. Waiting for a worker retry.",
  // Plan explanations (agents/planning/service.py and options.py)
  "The full order can ship by {date}.",
  "The first {quantity} units can ship by {first} and the rest by {date}.",
  "This plan meets the requested date with normal shifts.",
  "This is the earliest date the current machine time and material allow.",
  "This plan ships part of the order early and the rest later.",
  "This plan meets the date by adding overtime.",
  "This plan meets the date by moving other orders later.",
  "This plan still meets the date but keeps heavy machines out of peak tariff hours.",
  "Overtime is {hours} hours, costing {cost}.",
  "Estimated electricity is {energy} kWh, costing {cost}.",
  "That is an estimated {cost} less than the normal plan.",
  "The electricity rates and machine kW are not confirmed in Settings, so this plan is not recommended for its saving.",
  "Electricity is about {energy} kWh, costing {cost}.", // plans made before the two estimate sentences above
  "That is {cost} less than the normal plan.",
  "It finishes {count} day(s) later than the normal plan.",
  "It finishes {count} day(s) later than the normal plan, so it is offered but not recommended.",
  "{machine} stopped during step {step} with {finished} of {total} pieces finished, so this plan makes the other {rest}.",
  "{machine} stopped during step {step} and no count was reported, so this plan makes all {total} pieces of that job again.",
  "This option moves {count} other order(s).",
  "Adjusted from PLC telemetry: {notes}.",
  "Material cost was estimated as zero for {list}.",
  "The solver returned a feasible schedule before it could establish optimality.",
  "The due date has already passed, so no plan can be on time; overtime, a split or moving other orders is offered only when it finishes at least a day sooner.",
  "Other options were skipped because {reasons}.",
  "Earliest delivery is {date}.",
  "Best feasible delivery found within the solver time limit is {date}.",
  // Why a plan option was skipped
  "a material shortage has no supplier lead time",
  "no unstarted locked work remains to reschedule",
  "an interrupted operation requires a production count before replanning",
  "the solver reached its time limit before establishing feasibility",
  "the solver reached its time limit",
  "no feasible schedule was found in the planning window",
  "no lower-priority order needed to move",
  "the regular schedule finishes after the due date",
  "a regular schedule that meets the due date could not be established",
  "started orders keep their previously planned batch quantities",
  "a split requires a due date and a remaining quantity that cannot ship together",
  "the normal shift already meets the due date",
  "an overtime option requires a due date",
  "there is no later lower-priority work to move for an unmet due date",
  "it needs a due date, a peak rate above the off-peak rate, and a heavy machine",
  "the normal plan does not meet the due date, so there is no time to spare",
  "the normal plan already keeps heavy machines out of peak hours",
  "keeping heavy machines out of peak hours does not save money here",
  "there is not enough off-peak shift time before the due date",
  // Notes on PO fields (agents/order/extraction.py)
  "Printed and extracted line counts differ. Check for missing or duplicated lines.",
  "Cannot match this part to a unique printed line",
  "Printed quantity times unit price differs from the line total",
  "Value differs from the printed row for this part",
  "Number was not found in the document",
  "Number differs from its source quote",
  "Value is not a number",
  "Value was not found in the document",
  "Quoted source text was not found in the document",
  "Could not compare email body with attachment",
  "Cannot uniquely match email items to the attachment. Review both sources.",
  "Email body and attachment disagree; review both source quotes",
  "Email comparison quote could not be verified; review both sources",
  "Ambiguous delivery date. Confirm day and month with the buyer.",
  "Multiple delivery dates. Confirm the schedule before planning.",
  "Delivery date differs from the printed date",
  "Order is linked to {code} ({name}) but the PO names {other}",
  "Matched by sender email to customer {code}",
  "From {sender}",
  "Sent from {address}, which is not on file for {code}. Check who sent it",
  "New customer {code} added from this email. Check the details in Master data",
  "Value exceeds its maximum length",
  "Low extraction confidence",
  "Customer could not be matched",
  "PO number is required",
  "An ISO delivery date is required",
  "No purchase order lines were found",
  "Part could not be uniquely matched",
  "{part} rev {revision} exists under another customer. Verify customer {code}, then ask Ping to add this part for {customer}.",
  "Verify the revision to identify a part",
  "Revision differs from master data",
  "A positive quantity is required",
  "Invalid unit price",
  "Differs from the open quotation",
  "Confirm against the emailed PO",
  "Possible duplicate of {order} (same PO number and revision)",
  "Revision of {order}, which is already {status}; change that order by hand",
  "{name} is already a customer. Type its customer code instead.",
  // Ping's guide (api/guide.py)
  "Check who sent this PO. If it is a real customer, press “Sender checked, read this PO”. If not, cancel the order.",
  "Reply “reuse drawing” in this PO chat to review the drawing and DFM. Tap Apply to continue to Materials, or open Previous DFM to start a new design.",
  "Then press Complete DFM.",
  "Open the plan and approve the recommended option, or ask Ping to approve it for you.",
  "Fix that, then press Re-plan.",
  "Stock came back after this plan was made. Press Re-plan to use it.",
  "A draft purchase request was made. Order it from your supplier, then record the arrival under Materials.",
  "Read the customer's reply and press Review customer reply.",
  "Review the recipient and customer reply. Approve and send by Gmail after checking the promised date.",
  "Review the customer reply. Send it yourself, then mark it sent.",
  "Press Retry the failed step. If it fails again, ask Ping why.",
  "This step cannot be run again. Press Cancel order, then ask the customer to send the PO again (or ask your admin to look at it).",
  "The agents or Docker have probably stopped. Start them again (docker compose up -d) or ask your admin.",
  "The order and its background workflow disagree. Ask Ping “why is this order stuck” or ask your admin.",
  "Check the customer and revision for {part}. If this customer needs a new part, press “Ask Ping to do it”. Check the customer code and any copied steps before pressing Apply.",
  "Customer “{name}” is not in the system. If it is a new customer, press “Add as new customer”. If not, type the customer's code or exact name.",
  "Compare the highlighted fields with the PO, correct any that are wrong, then press Confirm fields.",
  "Compare the highlighted fields with the PO and correct any that are wrong.",
  "When the steps above are done, press Confirm fields.",
  "Then press Confirm fields.",
  "Press Confirm fields.",
  "Fix: {hint}.",
  "press “Add as new customer”, or type its exact name or code",
  "check the customer code and revision, then ask Ping to add the part for this customer if missing",
  "type the date as YYYY-MM-DD",
  "{machine} lost its PLC connection (the displayed status is the last known value, not a machine breakdown).",
  "{machine} PLC heartbeat stopped advancing; the displayed status may be out of date (not a machine breakdown).",
  "Last error: {error}.",
  "Open Settings -> PLC and press Test connection (Probe) to check OpenPLC.",
  // Why no plan could be made (orchestrator/no_plan.py)
  "All the machine work of this order has already started, so there is nothing left to move.",
  // Deleting a completed order (orchestrator/delete_order.py)
  "Only a completed order can be deleted.",
  "Wait for Ping to finish answering about this order, then delete it.",
  "An email for this order is still being sent. Try again in a few minutes.",
  "The order was deleted.",
  "Do not re-plan: that would plan the full quantity again. Check with the factory floor whether the running job can finish, and ask your admin to correct the order.",
  "Part {parts} has no machine steps, so the planner does not know how to make it.",
  "Ask your admin to add the machine steps for this part, then press Re-plan.",
  "No working shifts are set, so there is no machine time to plan.",
  "Ask your admin to add the factory's shifts, then press Re-plan.",
  "A step needs a machine of type “{type}”, but no machine has that type.",
  "The closest is {machine}, which has type “{type}”.",
  "On the Factory floor, edit the right machine and set its type to “{type}”, then press Re-plan.",
  "This order needs {machines}, which is in maintenance with no end date, and no other machine can do that step.",
  "This order needs {machines}, which are in maintenance with no end date, and no other machine can do that step.",
  "Ask your admin to set an end date for the maintenance, then press Re-plan.",
  "If {machine} is working again, set it back to Idle. Then press Re-plan.",
  "A material was short and its supplier has no delivery time, so the planner had no start date.",
  "Check that the material has arrived or is on order under Materials, then press Re-plan.",
  "The planner ran out of time before it found a plan. The order itself may be fine.",
  "Press Re-plan to try again. It gets a second, longer try by itself.",
  "This order had a plan, but it was removed when other jobs on the machine changed.",
  "Press Re-plan to make a new one.",
  "The planner found no free machine time for this order last time.",
  "Press Re-plan to try again with today's schedule. If it fails again, free some machine time under Schedule first.",
  // Agent huddles (orchestrator/huddles.py)
  "{machine} is busy longer because a running job is late",
  "{machine} is unavailable: {reason}",
  "{machine} typical historical repair time: {hours} h.",
  "CP-SAT conflict check flagged:",
  "Machine conflict on {machine}: {first} ({start}) overlaps {second} ({end}).",
  "Re-negotiated in Round 2.",
];

/** The start of a text that is this sentence, with its values. A value in front is one code, never a whole sentence. */
function sentencePattern(sentence: string): RegExp {
  const parts = sentence.split(/\{(\w+)\}/).map((part, index) => {
    if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (part === "task") return "(?<task>[^.]+?)";
    return `(?<${part}>${sentence.startsWith(`{${part}}`) ? "\\S+?" : ".+?"})`;
  });
  return new RegExp(`^${parts.join("")}${/[.:]$/.test(sentence) ? "(?=;|\\s|$)" : "(?=;|\\.\\s|\\.?$)"}`);
}
const patterns = SENTENCES.map((sentence) => [sentencePattern(sentence), sentence] as const);

/** "03 January 2027" in the chosen language. */
function localDate(text: string): string {
  const day = /^\d{2} [A-Z][a-z]+ \d{4}$/.test(text) ? new Date(`${text} 12:00 UTC`) : null;
  return day && !Number.isNaN(day.getTime()) ? formatDate(day.toISOString().slice(0, 10)) : text;
}

/** "split: no schedule was found; overtime: ..." */
function skippedReasons(text: string): string {
  return text.split(/; (?=[a-z ]+: )/).map((entry) => {
    const [kind, ...reason] = entry.split(": ");
    return `${stateLabel(kind.replaceAll(" ", "_"))}: ${serverText(reason.join(": "))}`;
  }).join("; ");
}

/** "CNC-01 (+5% cycle speed, +3m setup)" */
function telemetryNotes(text: string): string {
  return text
    .replace(/([+-]\d+%) cycle speed/g, (_, percent: string) => translate("{percent} cycle speed", { percent }))
    .replace(/(\+\d+)m setup/g, (_, minutes: string) => translate("{minutes} min setup", { minutes }));
}

function valueText(name: string, value: string): string {
  if (name === "reasons") return skippedReasons(value);
  if (name === "notes") return telemetryNotes(value);
  if (name === "status") return stateLabel(value);
  if (name === "hint") return serverText(value);
  if (["task", "reason", "other"].includes(name)) return translate(value);
  return localDate(value);
}

/** "Line 1 part number: " in front of a problem, as Ping's guide writes it. */
function fieldPrefix(text: string): { length: number; label: string } | null {
  const match = /^(?:Line (\d+) )?([A-Za-z][A-Za-z ]+): /.exec(text);
  if (!match) return null;
  const [prefix, line, name] = match;
  const field = name === "PO number" || name === "PO revision" ? translate(name) : stateLabel(name.replaceAll(" ", "_"));
  if (!line && field === name) return null;
  return { length: prefix.length, label: line ? translate("Line {number} {field}", { number: line, field }) : field };
}

/** What the server wrote in English, in the chosen language, sentence by sentence. */
export function serverText(message: string): string {
  const language = useLocale.getState().language;
  if (language === "en" || !message) return message;
  const whole = translate(message);
  if (whole !== message) return whole;
  const chinese = language === "zh-Hans";
  let rest = message;
  let result = "";
  while (rest) {
    let found = false;
    let asWritten = false;
    for (const [pattern, sentence] of patterns) {
      const match = pattern.exec(rest);
      if (!match) continue;
      const values = Object.entries(match.groups ?? {}).map(([name, value]) => [name, valueText(name, value)]);
      result += translate(sentence, Object.fromEntries(values));
      rest = rest.slice(match[0].length);
      found = true;
      break;
    }
    const prefix = found ? null : fieldPrefix(rest);
    if (prefix) {
      result += prefix.label + (chinese ? "：" : ": ");
      rest = rest.slice(prefix.length);
      continue;
    }
    if (!found) {
      // Not a known sentence: keep it as written, up to where the next one starts.
      const unknown = /^.+?(?:[.!?](?=\s)|(?=; )|$)/s.exec(rest)?.[0] ?? rest;
      result += translate(unknown);
      asWritten = translate(unknown) === unknown;
      rest = rest.slice(unknown.length);
    }
    const separator = /^(;\s*|\.\s*|\s+)/.exec(rest)?.[0] ?? "";
    rest = rest.slice(separator.length);
    if (asWritten) result += separator;
    else if (separator.startsWith(";")) result += chinese ? "；" : "; ";
    else if (separator.startsWith(".")) result += chinese ? "。" : rest ? ". " : ".";
    else if (rest && separator) result += chinese && result.endsWith("。") ? "" : " ";
  }
  return result;
}

/** ["body", "routes", 0, "setup_minutes"] -> "Routes 1 · Setup minutes" */
function refusedField(location: unknown): string {
  const names = (Array.isArray(location) ? location : []).filter((part) => part !== "body" && part !== "query" && part !== "path");
  return names.map((part) => typeof part === "number" ? String(part + 1) : stateLabel(String(part))).join(" ").replace(/ (\d+) /g, " $1 · ");
}

/** Why a request failed, in the chosen language. When the server names the boxes it refused, so does this. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError && Array.isArray(error.detail)) {
    const fields = [...new Set(error.detail.map((problem: { loc?: unknown }) => refusedField(problem?.loc)).filter(Boolean))];
    if (fields.length) return translate("Check this and try again: {fields}.", { fields: fields.join(", ") });
  }
  return error instanceof Error ? serverText(error.message) : translate("Something went wrong.");
}

/** After a failed refresh the last data stays on screen, unless it is gone or this person may no longer see it. */
export function keepsData(error: unknown): boolean {
  return !(error instanceof ApiError && (error.status === 403 || error.status === 404));
}
