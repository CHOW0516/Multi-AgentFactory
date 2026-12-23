import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import Tutorial from "../../src/global/tutorial";
import { useLocale } from "../../src/i18n/locale";
import type { Preferences } from "../../src/i18n/preferences";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

describe("Tutorial video", () => {
  let saved: Partial<Preferences>;
  let patches: unknown[];

  beforeEach(() => {
    saved = { language: "en", theme: "light", tutorial_seen: false };
    patches = [];
    registerMock("GET", "/me/preferences", () => ({ ...saved }));
    registerMock("PATCH", "/me/preferences", ({ body }) => {
      patches.push(body);
      saved = { ...saved, ...(body as Partial<Preferences>) };
      return { ...saved };
    });
    useLocale.getState().select("en");
    logInAs("manager");
  });

  it("opens by itself on the first login, and closing it is remembered", async () => {
    renderPage(<Tutorial />);
    const dialog = await screen.findByTestId("tutorial");
    expect(within(dialog).getByText("Welcome! See how the app works")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Start using the app" }));
    expect(screen.queryByTestId("tutorial")).not.toBeInTheDocument();
    await waitFor(() => expect(patches).toEqual([{ tutorial_seen: true }]));
  });

  it("is remembered as well when it is closed with Escape", async () => {
    renderPage(<Tutorial />);
    await screen.findByTestId("tutorial");
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(patches).toEqual([{ tutorial_seen: true }]));
  });

  it("stays closed for someone who has seen it, and the ? button opens it again", async () => {
    saved.tutorial_seen = true;
    renderPage(<Tutorial />);
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByTestId("tutorial")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Watch the tutorial" }));
    await userEvent.click(within(screen.getByTestId("tutorial")).getByRole("button", { name: "Close" }));
    expect(patches).toEqual([]);
  });

  it("does not open by itself when the server does not know the setting yet", async () => {
    delete saved.tutorial_seen;
    renderPage(<Tutorial />);
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByTestId("tutorial")).not.toBeInTheDocument();
  });

  it("downloads nothing before play, uses the app language, and says when the video cannot load", async () => {
    saved.tutorial_seen = true;
    useLocale.getState().select("ms");
    renderPage(<Tutorial />);
    await userEvent.click(screen.getByRole("button", { name: "Tonton tutorial" }));
    const video = screen.getByTestId("tutorial").querySelector("video")!;
    expect(video.preload).toBe("none");
    expect(video.getAttribute("src")).toContain("tutorial-ms");
    const play = vi.spyOn(video, "play").mockRejectedValue(new Error("no file"));
    await userEvent.click(screen.getByRole("button", { name: "Mainkan video" }));
    expect(play).toHaveBeenCalledOnce();
    expect(video.controls).toBe(true);
    fireEvent.error(video);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
