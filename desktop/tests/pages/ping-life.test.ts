import { describe, expect, it } from "vitest";
import { planFlight } from "../../src/global/chat/ping3d/flight";
import { ACTS, controlReaction, dropReaction, frameGap, heldMood, pageReaction, pokeReaction } from "../../src/global/chat/ping3d/life";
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

  it("tires of being clicked, and of being shaken", () => {
    expect([1, 2, 4, 9].map((count) => pokeReaction(count).mood)).toEqual(["happy", "delighted", "annoyed", "grumpy"]);
    expect([0, 3, 8].map((turns) => heldMood(turns, 1))).toEqual(["excited", "annoyed", "queasy"]);
    expect(dropReaction(0, 100).first.mood).toBe("proud");
    expect(dropReaction(0, 2000).first.mood).toBe("surprised");
    expect(dropReaction(8, 100).then?.mood).toBe("annoyed");
  });

  it("flies in an arc that stays in the window and carries on when sent elsewhere", () => {
    const from = { x: 16, y: 812, vx: 0, vy: 0, ax: 0, ay: 0 }, to = { x: 1225, y: 40 };
    const flight = planFlight(from, to, false);
    const end = flight.at(flight.seconds);
    expect([end.x, end.y]).toEqual([expect.closeTo(to.x, 3), expect.closeTo(to.y, 3)]);
    for (let i = 0; i <= 20; i++) expect(flight.at(flight.seconds * i / 20).y).toBeGreaterThan(-6);

    const middle = flight.at(flight.seconds / 2);
    const redirected = planFlight(middle, { x: 300, y: 500 }, true);
    const start = redirected.at(0), stop = redirected.at(redirected.seconds);
    expect([start.x, start.y, start.vx, start.vy]).toEqual([middle.x, middle.y, middle.vx, middle.vy]);
    expect([stop.x, stop.y]).toEqual([expect.closeTo(300, 3), expect.closeTo(500, 3)]);
    expect(planFlight(from, { x: 60, y: 812 }, false).seconds).toBeLessThan(flight.seconds);
  });

  it("builds a small model with no broken numbers", () => {
    const { vertices } = buildModel();
    expect(vertices.every(Number.isFinite)).toBe(true);
    expect(vertices.byteLength).toBeLessThan(700_000);
  });
});
