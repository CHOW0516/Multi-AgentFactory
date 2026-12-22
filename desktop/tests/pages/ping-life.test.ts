import { describe, expect, it } from "vitest";
import { ACTS, controlReaction, frameGap, pageReaction } from "../../src/global/chat/ping3d/life";
import { buildModel } from "../../src/global/chat/ping3d/model";

function control(html: string) {
  document.body.innerHTML = html;
  return controlReaction(document.body.querySelector("[data-click]")!);
}

describe("Ping's reactions", () => {
  it("greets each section in its own way, including pages inside it", () => {
    expect(pageReaction("/materials").act).toBe("weigh");
    expect(pageReaction("/orders/42")).toEqual(pageReaction("/orders"));
    expect(pageReaction("/not-a-page").act).toBe("hop");
  });

  it("reacts to what was picked and ignores plain text", () => {
    expect(control('<button class="button button-danger"><b data-click>Reject</b></button>')?.mood).toBe("worried");
    expect(control('<input data-click type="checkbox" checked>')?.act).toBe("nod");
    expect(control('<input data-click type="checkbox">')?.act).toBe("shake");
    expect(control("<p data-click>Text</p>")).toBeNull();
    expect(control('<div class="ping-launcher-area"><button data-click class="button-primary"></button></div>')).toBeNull();
  });

  it("draws less the calmer it is, and nothing while hidden", () => {
    const calm = { hidden: false, moving: false, asleep: false };
    expect(frameGap({ ...calm, moving: true })).toBeLessThan(frameGap(calm));
    expect(frameGap(calm)).toBeLessThan(frameGap({ ...calm, asleep: true }));
    expect(frameGap({ ...calm, moving: true, hidden: true })).toBe(Infinity);
  });

  it("ends every movement on the ground, facing front", () => {
    for (const [name, act] of Object.entries(ACTS)) {
      const end = act.at(1);
      expect(end.y ?? 0, name).toBeCloseTo(0, 5);
      expect(Math.sin(end.yaw ?? 0), name).toBeCloseTo(0, 5);
      expect(end.stretch ?? 0, name).toBeCloseTo(0, 5);
    }
  });

  it("builds a small model with no broken numbers", () => {
    const { vertices } = buildModel();
    expect(vertices.every(Number.isFinite)).toBe(true);
    expect(vertices.byteLength).toBeLessThan(700_000);
  });
});
