import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError, apiFetch } from "../../src/api/client";
import { useLocale } from "../../src/i18n/locale";
import { LoginPage } from "../../src/pages/login/LoginPage";
import { useAuthStore } from "../../src/shell/auth-store";

vi.mock("../../src/api/client", async (original) => ({
  ...await original<typeof import("../../src/api/client")>(), apiFetch: vi.fn(),
}));

let answerHealth: () => Promise<unknown>;
let answerLogin: () => Promise<unknown>;

beforeEach(() => {
  useLocale.getState().select("en");
  answerHealth = async () => ({ status: "ok" });
  answerLogin = async () => { throw new ApiError(401, "Unauthorized"); };
  vi.mocked(apiFetch).mockImplementation(((path: string) => path === "/health" ? answerHealth() : answerLogin()) as typeof apiFetch);
});

function renderLogin() {
  const { container } = render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><LoginPage /></MemoryRouter></QueryClientProvider>);
  return () => container.querySelector(".login-panel")!.getAttribute("data-lamp");
}

async function pressLogIn() {
  await userEvent.type(screen.getByLabelText("Email"), "aisha@factory.local");
  await userEvent.type(screen.getByLabelText("Password"), "wrong");
  await userEvent.click(screen.getByRole("button", { name: "Log in" }));
}

it("lights green when the server answers", async () => {
  const lamp = renderLogin();
  expect(lamp()).toBe("amber");
  expect(await screen.findByText("Server online")).toBeInTheDocument();
  expect(lamp()).toBe("green");
});

it("lights red when the server does not answer", async () => {
  answerHealth = async () => { throw new TypeError("Failed to fetch"); };
  const lamp = renderLogin();
  expect(await screen.findByText("Server offline")).toBeInTheDocument();
  expect(lamp()).toBe("red");
});

it("lights red for a wrong password and clears it when the person types again", async () => {
  const lamp = renderLogin();
  await screen.findByText("Server online");
  await pressLogIn();
  expect(await screen.findByRole("alert")).toHaveTextContent("Wrong email or password.");
  expect(lamp()).toBe("red");
  await userEvent.type(screen.getByLabelText("Password"), "x");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(lamp()).toBe("green");
});

it("lights amber and blocks a second press while logging in", async () => {
  answerLogin = () => new Promise(() => undefined);
  const lamp = renderLogin();
  await pressLogIn();
  expect(lamp()).toBe("amber");
  expect(screen.getByRole("button", { name: "Logging in…" })).toBeDisabled();
});

it("changes the language from the knob", async () => {
  renderLogin();
  await userEvent.click(screen.getByRole("radio", { name: "Bahasa Melayu" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Log masuk" })).toBeInTheDocument());
  expect(screen.getByRole("radio", { name: "Bahasa Melayu" })).toBeChecked();
});

it("says why it is shown after the session ended, and does not accept an answer without a login", async () => {
  useAuthStore.setState({ token: null, user: null, sessionEnded: true });
  answerLogin = async () => new Blob(["<h1>Sign in to the network</h1>"]);
  renderLogin();
  expect(screen.getByText("Your session has ended. Log in again to continue.")).toBeInTheDocument();
  await pressLogIn();
  expect(await screen.findByRole("alert")).toHaveTextContent("Cannot reach the server.");
  expect(useAuthStore.getState().token).toBeNull();
  useAuthStore.setState({ sessionEnded: false });
});
