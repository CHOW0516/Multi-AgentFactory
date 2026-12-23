import { afterEach, expect, it, vi } from "vitest";
import { revealTheme } from "../../src/theme/theme-reveal";
import { useThemeStore } from "../../src/theme/theme-store";

afterEach(() => { document.body.innerHTML = ""; Reflect.deleteProperty(document, "startViewTransition"); });

it("keeps Ping live while the new theme spreads, and leaves nothing behind", async () => {
  document.body.innerHTML = '<button></button><div class="ping-launcher-area"></div>';
  const ping = document.querySelector<HTMLElement>(".ping-launcher-area")!;
  let finish = () => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  document.documentElement.animate = vi.fn();
  Object.assign(document, { startViewTransition: (change: () => void) => {
    change();
    return { ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), finished };
  } });
  await revealTheme("dark", document.querySelector("button")!);
  expect(useThemeStore.getState().theme).toBe("dark");
  expect(ping.style.getPropertyValue("view-transition-class")).toBe("live");
  finish();
  await vi.waitFor(() => expect(ping.style.getPropertyValue("view-transition-name")).toBe(""));
  vi.unstubAllGlobals();
});
