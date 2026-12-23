import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "../../src/api/client";
import { users } from "../../src/components/mock-data";
import { useLocale, type Language } from "../../src/i18n/locale";
import { useAccountPreferences, usePreferences } from "../../src/i18n/preferences";
import { LoginPage } from "../../src/pages/login/LoginPage";
import { useAuthStore } from "../../src/shell/auth-store";

vi.mock("../../src/api/client", async (original) => ({
  ...await original<typeof import("../../src/api/client")>(), apiFetch: vi.fn(),
}));

let savedLanguage: Language;
let savingFails: boolean;
const saves: unknown[] = [];

beforeEach(() => {
  localStorage.clear();
  useLocale.getState().select("en");
  useAuthStore.setState({ token: null, user: null, ready: true });
  savedLanguage = "en";
  savingFails = false;
  saves.length = 0;
  vi.mocked(apiFetch).mockImplementation((async (path: string, options?: { method?: string; body?: { language: Language } }) => {
    if (path === "/me/preferences") {
      if (options?.method === "PATCH") {
        saves.push(options.body);
        if (savingFails) throw new ApiError(500, "Server error");
        savedLanguage = options.body!.language;
      }
      return { language: savedLanguage, theme: "light" };
    }
    if (path === "/settings") return { timezone: "Asia/Kuala_Lumpur" };
    return { status: "ok" };
  }) as typeof apiFetch);
});

function TestApp() {
  useAccountPreferences();
  const user = useAuthStore((state) => state.user);
  const accountLanguage = usePreferences().data?.language;
  return user ? <p>Account language: {accountLanguage}</p> : <LoginPage />;
}

const openApp = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><TestApp /></MemoryRouter></QueryClientProvider>);
const logIn = () => act(() => useAuthStore.setState({ user: users[0] }));

it("keeps the language chosen on the login page and saves it to the account", async () => {
  openApp();
  await userEvent.click(screen.getByRole("radio", { name: "简体中文" }));
  logIn();
  expect(await screen.findByText("Account language: zh-Hans")).toBeInTheDocument();
  expect(useLocale.getState().language).toBe("zh-Hans");
  expect(saves).toEqual([{ language: "zh-Hans" }]);
});

it("remembers the choice when the app is closed before logging in", async () => {
  const firstOpening = openApp();
  await userEvent.click(screen.getByRole("radio", { name: "Bahasa Melayu" }));
  firstOpening.unmount();
  openApp();
  logIn();
  expect(await screen.findByText("Account language: ms")).toBeInTheDocument();
});

it("uses the account language when nobody touched the choice", async () => {
  savedLanguage = "ms";
  openApp();
  logIn();
  await waitFor(() => expect(useLocale.getState().language).toBe("ms"));
  expect(saves).toEqual([]);
});

it("does not pass one person's choice on to the next person", async () => {
  openApp();
  await userEvent.click(screen.getByRole("radio", { name: "简体中文" }));
  logIn();
  await screen.findByText("Account language: zh-Hans");
  act(() => useAuthStore.setState({ user: null }));
  savedLanguage = "ms";
  act(() => useAuthStore.setState({ user: users[1] }));
  await waitFor(() => expect(useLocale.getState().language).toBe("ms"));
  expect(saves).toHaveLength(1);
});

it("keeps the chosen language on screen when saving fails", async () => {
  savingFails = true;
  openApp();
  await userEvent.click(screen.getByRole("radio", { name: "简体中文" }));
  logIn();
  await waitFor(() => expect(saves).toHaveLength(1));
  expect(await screen.findByText("Account language: en")).toBeInTheDocument();
  expect(useLocale.getState().language).toBe("zh-Hans");
});
