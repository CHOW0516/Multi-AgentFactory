// Small display helpers shared by all pages.
import type { OrderState } from "../api/types";
import { formatLocale, translate, useLocale } from "../i18n/locale";

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? value :
    new Intl.DateTimeFormat(formatLocale(), { day: "2-digit", month: "short", year: "numeric" }).format(date);
}

export function formatDateTime(value: string | null | undefined, timeZone = useLocale.getState().timezone): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value :
    new Intl.DateTimeFormat(formatLocale(), {
      timeZone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
    }).format(date);
}

export function formatNumber(value: string | number | null | undefined, decimals = 0): string {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  if (Number.isNaN(number)) return String(value);
  return number.toLocaleString(formatLocale(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function formatMoney(value: string | number | null | undefined, currency = "MYR"): string {
  if (value === null || value === undefined || value === "") return "—";
  return `${currency} ${formatNumber(value, 2)}`;
}

/** "3 h", "2 d", "12 min" since the given time. */
export function timeSince(value: string, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.round((now.getTime() - new Date(value).getTime()) / 60000));
  if (minutes < 60) return translate("{count} min", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return translate("{count} h", { count: hours });
  return translate("{count} d", { count: Math.round(hours / 24) });
}

/** "REPLY_DRAFTED" -> "Reply drafted" */
export function stateLabel(state: OrderState | string): string {
  if (state === "NOT_PO") return translate("Not a PO");
  const words = state.toLowerCase().split("_").join(" ");
  return translate(words.charAt(0).toUpperCase() + words.slice(1));
}

// Server sentences that carry a material code, a number or a task name.
const SERVER_SENTENCES: [RegExp, string][] = [
  [/^(?<material>\S+): short (?<quantity>.+)\.$/, "{material}: short {quantity}."],
  [/^(?<material>\S+): arrival date unknown\.$/, "{material}: arrival date unknown."],
  [/^(?<material>\S+): stock is sufficient but not fully reserved\.$/, "{material}: stock is sufficient but not fully reserved."],
  [/^(?<material>\S+): stock is negative \((?<stock>.+)\)\.$/, "{material}: stock is negative ({stock})."],
  [/^(?<material>\S+): no stock count is recorded\.$/, "{material}: no stock count is recorded."],
  [/^(?<material>\S+): last stock count is older than (?<days>\S+) days\.$/, "{material}: last stock count is older than {days} days."],
  [/^(?<task>.+) failed after (?<count>\d+) attempts\.$/, "{task} failed after {count} attempts."],
  [/^(?<task>.+)\. Background processing; no decision is needed\.$/, "{task}. Background processing; no decision is needed."],
  [/^(?<task>.+)\. Waiting for a worker retry\.$/, "{task}. Waiting for a worker retry."],
];

/** A sentence the server wrote in English, in the chosen language when it is a known one. */
export function serverText(message: string): string {
  for (const [pattern, template] of SERVER_SENTENCES) {
    const values = pattern.exec(message)?.groups;
    if (values) return translate(template, { ...values, ...(values.task ? { task: translate(values.task) } : {}) });
  }
  return translate(message);
}

/** "on_time_delivery" -> "On time delivery" */
export function nameLabel(name: string): string {
  return stateLabel(name);
}

export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
