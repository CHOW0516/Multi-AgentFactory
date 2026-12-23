import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TutorialButton from "../../src/global/tutorial";
import { useLocale } from "../../src/i18n/locale";
import route from "../../src/pages/tutorials/route";
import { TutorialsPage } from "../../src/pages/tutorials/TutorialsPage";
import { tutorials } from "../../src/pages/tutorials/tutorials";
import { canOpen } from "../../src/shell/routes";
import { translate } from "../../src/i18n/locale";
import { renderPage } from "./helpers";

describe("Tutorials page", () => {
  beforeEach(() => useLocale.getState().select("en"));

  it("is open to every department, and the ? button leads to it", () => {
    for (const role of ["manager", "planner", "sales", "store", "qc"] as const) expect(canOpen(route, role, [])).toBe(true);
    renderPage(<TutorialButton />);
    expect(screen.getByRole("link", { name: "Watch the tutorial" }).getAttribute("href")).toContain(route.path);
  });

  it("downloads nothing before play, and says when the video cannot load", async () => {
    const { container } = renderPage(<TutorialsPage />);
    const video = container.querySelector("video")!;
    expect(video.preload).toBe("none");
    expect(video.controls).toBe(false);
    const play = vi.spyOn(video, "play").mockRejectedValue(new Error("no file"));
    await userEvent.click(screen.getByRole("button", { name: "Play the video" }));
    expect(play).toHaveBeenCalledOnce();
    expect(video.controls).toBe(true);
    fireEvent.error(video);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("shows the video of the app language, also after a language change", () => {
    const { container } = renderPage(<TutorialsPage />);
    expect(container.querySelector("video")!.getAttribute("src")).toContain("tutorial-en");
    act(() => useLocale.getState().select("ms"));
    expect(container.querySelector("video")!.getAttribute("src")).toContain("tutorial-ms");
  });

  it("has a Chinese and a Malay text for every video", () => {
    for (const text of tutorials.flatMap(({ title, description }) => [title, description])) {
      expect(translate(text, undefined, "zh-Hans")).not.toBe(text);
      expect(translate(text, undefined, "ms")).not.toBe(text);
    }
  });
});
