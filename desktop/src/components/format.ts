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

/** A typed plain number, or NaN. "1e5", "0x10" and "1,5" are typing mistakes, not amounts. */
export function typedNumber(text: string): number {
  return /^\s*-?(?:\d+\.?\d*|\.\d+)\s*$/.test(text) ? Number(text) : NaN;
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
