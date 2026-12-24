import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "../../src/api/client";
import type { MachineOverview } from "../../src/api/types";
import { useCapabilitiesSync } from "../../src/components/roles";
import { machines } from "../../src/components/mock-data";
import { MachineDrawer } from "../../src/pages/factory-floor/MachineDrawer";
import { SettingsPage } from "../../src/pages/settings/SettingsPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (original) => ({
  ...await original<typeof import("../../src/api/client")>(), apiFetch: vi.fn(),
}));

const night = { id: "s1", name: "Night", weekday: 1, start_time: "22:00", end_time: "06:00" };
const day = { id: "s2", name: "Day", weekday: 0, start_time: "08:00", end_time: "17:00" };
const memory = { id: "m1", scope_type: "customer", scope_key: "Apex", summary: "Never ship in parts", source_type: "user_note", source_id: null,
  confidence: 1, created_at: "2026-12-20T03:00:00Z", created_by_name: "Aisha" };
let answers: Record<string, unknown>;
let sent: { method: string; path: string; body: unknown }[];
let refuse: ApiError | null;

beforeEach(() => {
  sent = [];
  refuse = null;
  answers = { "/shifts": [day, night], "/holidays": [{ id: "h1", holiday_date: "2027-01-01", name: "New Year" }], "/memories?limit=50": [memory],
    "/settings": { app_mode: "demo", currency: "MYR", timezone: "Asia/Kuala_Lumpur", values: {} } };
  vi.mocked(apiFetch).mockImplementation((async (path: string, options?: { method?: string; body?: unknown }) => {
    if (options?.method && options.method !== "GET") {
      sent.push({ method: options.method, path, body: options.body });
      if (refuse) throw refuse;
      return undefined;
    }
    return answers[path] ?? [];
  }) as typeof apiFetch);
  logInAs("admin");
});

const openTab = (tab: string) => renderPage(<SettingsPage />, { path: `/settings?tab=${tab}`, route: "/settings" });

it("adds a night shift and says that it ends the next day", async () => {
  openTab("calendar");
  const row = (await screen.findByText("Night")).closest("tr")!;
  expect(row).toHaveTextContent("ends the next day");
  expect(screen.getByText("Day", { selector: "td" }).closest("tr")).not.toHaveTextContent("ends the next day");

  fireEvent.click(within(row).getByRole("button", { name: "Edit Tue Night" }));
  const form = within(screen.getByRole("dialog", { name: "Edit shift" })).getByRole("form", { name: "Edit shift" });
  expect(within(form).getByText("ends the next day")).toBeInTheDocument();
  fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Late" } });
  fireEvent.click(within(form).getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(sent).toEqual([{ method: "PATCH", path: "/shifts/s1", body: { name: "Late", weekday: 1, start_time: "22:00", end_time: "06:00" } }]));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

it("asks before deleting a shift or holiday and shows why the server refused", async () => {
  openTab("calendar");
  refuse = new ApiError(409, "This is the only shift. Without a shift, no order can be planned. Add another shift first.");
  fireEvent.click(await screen.findByRole("button", { name: "Delete Mon Day" }));
  expect(sent).toEqual([]);
  fireEvent.click(within(screen.getByRole("dialog", { name: "Delete this shift?" })).getByRole("button", { name: "Delete" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This is the only shift.");

  refuse = null;
  fireEvent.click(screen.getByRole("button", { name: "Delete New Year" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: "Delete this holiday?" })).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(sent.at(-1)).toEqual({ method: "DELETE", path: "/holidays/h1", body: undefined }));
});

function MemoriesWithRights() {
  useCapabilitiesSync();
  return <SettingsPage />;
}

it("lists what Ping remembers and removes one after asking", async () => {
  renderPage(<MemoriesWithRights />, { path: "/settings?tab=memories", route: "/settings" });
  const row = (await screen.findByText("Never ship in parts")).closest("tr")!;
  expect(row).toHaveTextContent("Customer");
  expect(row).toHaveTextContent("Apex");
  expect(row).toHaveTextContent("Aisha");
  fireEvent.click(within(row).getByRole("button", { name: "Remove Never ship in parts" }));
  expect(sent).toEqual([]);
  fireEvent.click(within(screen.getByRole("dialog", { name: "Remove this memory?" })).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(sent).toEqual([{ method: "DELETE", path: "/memories/m1", body: undefined }]));
});

it("explains the empty memory list", async () => {
  answers["/memories?limit=50"] = [];
  openTab("memories");
  expect(await screen.findByText(/Ping remembers nothing yet/)).toBeInTheDocument();
});

it("says on the machine panel that a breakdown is already reported", async () => {
  const machine = machines[0];
  const start = new Date(Date.now() - 1000).toISOString();
  const overview = { machine: { ...machine, status: "down" }, current_job: null, next_jobs: [], utilisation_today: 0, recent_events: [],
    maintenance_history: [{ machine_id: machine.id, start_at: start, end_at: null, maintenance_type: "breakdown", note: null }] } as unknown as MachineOverview;
  answers[`/machines/${machine.id}/overview`] = overview;
  const floorMachine = { ...machine, current_order_number: null, part_count: 0, utilisation_today: 0 };
  renderPage(<MachineDrawer machine={floorMachine} onClose={() => {}} onLocate={() => {}} />);
  expect(await screen.findByText(/^Breakdown already reported at \d\d:\d\d$/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Update breakdown" })).toBeInTheDocument();
});
