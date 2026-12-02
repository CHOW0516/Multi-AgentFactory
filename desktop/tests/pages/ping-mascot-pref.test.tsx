import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import type { Preferences } from "../../src/i18n/preferences";
import ChatGlobal from "../../src/global/chat";
import { PreferencesTab } from "../../src/pages/settings/AccountSettings";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

describe("Show Ping mascot preference", () => {
  let savedPrefs: Preferences;

  beforeEach(() => {
    savedPrefs = { language: "en", chat_language: "auto", theme: "light", popups: true, show_ping_mascot: true };
    registerMock("GET", "/me/preferences", () => ({ ...savedPrefs }));
    registerMock("PATCH", "/me/preferences", ({ body }) => {
      savedPrefs = { ...savedPrefs, ...(body as Partial<Preferences>) };
      return { ...savedPrefs };
    });
    registerMock("GET", "/notifications", () => []);
  });

  it("unmounts QuickChat mascot immediately when toggled off while keeping top-bar Ping, shortcuts, and popups", async () => {
    logInAs("manager");
    renderPage(
      <>
        <ChatGlobal />
        <PreferencesTab />
      </>,
    );

    // Mascot is mounted by default
    expect(await screen.findByRole("button", { name: "Chat with Ping" })).toBeInTheDocument();
    const checkbox = await screen.findByTestId("pref-show-ping-mascot");
    expect(checkbox).toBeChecked();

    // Turn off Show Ping mascot and save
    await userEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    // Mascot unmounts immediately; popups remains true; top-bar Ping pill & Ctrl+Shift+A still work
    await waitFor(() => expect(screen.queryByRole("button", { name: "Chat with Ping" })).not.toBeInTheDocument());
    expect(savedPrefs.show_ping_mascot).toBe(false);
    expect(savedPrefs.popups).toBe(true);

    const topbarPill = screen.getByRole("button", { name: /^Ping(,|$)/ });
    expect(topbarPill).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole("heading", { name: "Ping" })).toBeInTheDocument();
  });
});
