// Mock master data shared by several pages (P4). Read-only lists plus simple create/update.
import { ApiError, registerMock } from "../api/client";
import type { CompanyDetails, HolidayOut, ShiftOut, UserOut } from "../api/types";
import { appSettings, customers, holidays, machines, parts, shifts, users } from "./mock-data";
import type { Preferences } from "../i18n/preferences";
import { useAuthStore } from "../shell/auth-store";

const preferences = new Map<string, Preferences>();
const defaults: Preferences = { language: "en", chat_language: "auto", theme: "light", popups: true, show_ping_mascot: true };
const currentUserId = () => useAuthStore.getState().user?.id ?? "";
registerMock("GET", "/me/preferences", () => preferences.get(currentUserId()) ?? defaults);
registerMock("PATCH", "/me/preferences", ({ body }) => {
  const key = currentUserId();
  const saved = { ...(preferences.get(key) ?? defaults), ...(body as Partial<Preferences>) };
  preferences.set(key, saved);
  return saved;
});
const readApprovalPolicy = () => {
  const user = users.find((entry) => entry.id === currentUserId());
  return {
    reminder_hours: appSettings.values.approval_reminder_hours ?? 4,
    escalation_hours: appSettings.values.approval_escalation_hours ?? 8,
    backup_approver_id: user?.backup_approver_id ?? null,
    eligible_backups: users.filter((entry) => entry.is_active && entry.role === "manager" && entry.id !== user?.id),
  };
};
registerMock("GET", "/approval-policy", readApprovalPolicy);
registerMock("PATCH", "/approval-policy", ({ body }) => {
  const change = body as { reminder_hours: number; escalation_hours: number; backup_approver_id: string | null };
  appSettings.values.approval_reminder_hours = change.reminder_hours;
  appSettings.values.approval_escalation_hours = change.escalation_hours;
  const user = users.find((entry) => entry.id === currentUserId());
  if (user) user.backup_approver_id = change.backup_approver_id;
  return readApprovalPolicy();
});
registerMock("GET", "/action-proposals", () => []);

registerMock("GET", "/users", () => users);
registerMock("POST", "/users", ({ body }) => {
  const input = body as Omit<UserOut, "id" | "is_active"> & { password: string };
  if (users.some((user) => user.email === input.email)) throw new ApiError(409, "A user with this email exists");
  const user: UserOut = { id: `0a000000-0000-4000-8000-${String(users.length + 1).padStart(12, "0")}`, name: input.name,
    email: input.email, role: input.role, backup_approver_id: input.backup_approver_id ?? null, is_active: true };
  users.push(user);
  return user;
});
registerMock("PATCH", "/users/:userId", ({ params, body }) => {
  const user = users.find((candidate) => candidate.id === params.userId);
  if (!user) throw new ApiError(404, "User not found");
  const { password: _password, ...changes } = body as Partial<UserOut> & { password?: string };
  return Object.assign(user, changes);
});
registerMock("GET", "/customers", () => customers);
registerMock("GET", "/parts", () => parts);
registerMock("GET", "/machines", () => machines);
registerMock("POST", "/machines", () => { throw new ApiError(409, "Add and place machines in Edit Floor"); });
registerMock("PATCH", "/machines/:machineId", () => { throw new ApiError(409, "Edit machine properties and placement in Edit Floor"); });
registerMock("PATCH", "/machines/:machineId/energy", ({ params, body }) => {
  const machine = machines.find((item) => item.id === params.machineId);
  if (!machine) throw new ApiError(404, "Machine not found");
  const change = body as { running_kw: number | null; idle_kw: number | null };
  machine.running_kw = change.running_kw === null ? null : String(change.running_kw);
  machine.idle_kw = change.idle_kw === null ? null : String(change.idle_kw);
  return machine;
});
registerMock("GET", "/shifts", () => shifts);
registerMock("POST", "/shifts", ({ body }) => {
  const shift: ShiftOut = { id: `0c000000-0000-4000-8000-${String(shifts.length + 1).padStart(12, "0")}`, ...(body as Omit<ShiftOut, "id">) };
  shifts.push(shift);
  return shift;
});
registerMock("GET", "/holidays", () => holidays);
registerMock("POST", "/holidays", ({ body }) => {
  const holiday: HolidayOut = { id: `0d000000-0000-4000-8000-${String(holidays.length + 1).padStart(12, "0")}`, ...(body as Omit<HolidayOut, "id">) };
  holidays.push(holiday);
  return holiday;
});
registerMock("GET", "/settings", () => appSettings);
let companyDetails: CompanyDetails = { company_name: "", company_address: "", company_phone: "", company_email: "", payment_terms: "" };
registerMock("GET", "/settings/company", () => companyDetails);
registerMock("PUT", "/settings/company", ({ body }) => (companyDetails = body as CompanyDetails));
registerMock("PATCH", "/settings", ({ body }) => {
  Object.assign(appSettings.values, (body as { values?: Record<string, number> }).values ?? body);
  return appSettings;
});
