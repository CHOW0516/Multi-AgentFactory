import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { MailboxTab } from "../../src/pages/settings/MailboxTab";
import { useAuthStore } from "../../src/shell/auth-store";
import { apiFetch } from "../../src/api/client";
import type { UserOut } from "../../src/api/types";

vi.mock("../../src/api/client", () => ({ API_BASE_URL: "http://127.0.0.1:8000", apiFetch: vi.fn() }));
const status = { source: "gmail", configured: true, account_email: "organisation@example.invalid", status: "expired",
  connected: false, scopes: [], last_sync_at: null, last_error: "Google authorization expired; reconnect" };
beforeEach(() => {
  vi.mocked(apiFetch).mockReset().mockResolvedValue(status);
  useAuthStore.setState({ user: { id: "admin", role: "admin" } as UserOut, token: "unused-app-session" });
  window.factoryGoogleMail = { connect: vi.fn().mockResolvedValue(undefined), cancel: vi.fn().mockResolvedValue(undefined) };
});
function view(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })) {
  return render(<QueryClientProvider client={queryClient}><MemoryRouter><MailboxTab /></MemoryRouter></QueryClientProvider>);
}
it("shows expired status and a reconnect path without exposing credentials", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  view(queryClient);
  expect(await screen.findByText("organisation@example.invalid")).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("expired");
  fireEvent.click(screen.getByRole("button", { name: "Reconnect Google" }));
  await waitFor(() => expect(window.factoryGoogleMail!.connect).toHaveBeenCalledOnce());
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["mailbox"] }));
  expect(screen.queryByText(/refresh_token|access_token|client_secret/)).not.toBeInTheDocument();
});
it("is absent for non-admin users and makes no mailbox request", () => {
  useAuthStore.setState({ user: { id: "sales", role: "sales" } as UserOut });
  view();
  expect(screen.queryByText("Shared Gmail mailbox")).not.toBeInTheDocument();
  expect(apiFetch).not.toHaveBeenCalled();
});
it("explains browser-only mode and disables connecting", async () => {
  delete window.factoryGoogleMail;
  view();
  expect(await screen.findByRole("button", { name: "Reconnect Google" })).toBeDisabled();
  expect(screen.getByText(/Connect from the desktop app/)).toBeInTheDocument();
});
