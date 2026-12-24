import { describe, expect, it } from "vitest";
import { agentModel } from "../../src/pages/agent-map/world/agent-models";
import { depthOfBreath, places, routes } from "../../src/pages/agent-map/world/agent-world";

const agents = (Object.keys(places) as (keyof typeof places)[]).filter((name) => name !== "orchestrator");

describe("3D agent map", () => {
  it("gives every agent a place and an object of its own", () => {
    for (const name of agents) {
      expect(agentModel(name), name).toBeTruthy();
    }
  });

  it("joins every agent with a pipe, but not the line simulator, which is a tool of planning", () => {
    const joined = agents.filter((name) => name !== "line_simulator");
    expect(Object.keys(routes).sort()).toEqual(joined.sort());
  });

  it("breathes deepest while working and holds still after a failure", () => {
    expect(depthOfBreath.working).toBeGreaterThan(depthOfBreath.resting);
    expect(depthOfBreath.failed).toBe(0);
  });

  it("gives every agent a robot, but not the line simulator", () => {
    for (const name of agents) expect(Boolean(agentModel(name).worker), name).toBe(name !== "line_simulator");
  });

  it("ends a round at rest before the robot stops, so nothing it carries hangs in the air", () => {
    for (const name of agents.filter((agent) => agent !== "line_simulator")) {
      const model = agentModel(name);
      const shown = () => { const parts: string[] = []; model.object.traverse((part) => { if (part.type === "Mesh") parts.push(`${part.visible} ${part.scale.x.toFixed(2)} ${part.position.x.toFixed(2)}`); }); return parts; };
      model.move(1, "resting", false, false);
      const [atRest, turn] = [shown(), model.worker!.object.rotation.y];
      let moved = 0;
      for (let step = 0; step < 100; step++) {
        model.move(0.1, step < 30 ? "working" : "resting", false, false);
        moved = Math.max(moved, Math.abs(model.worker!.object.rotation.y - turn));
      }
      expect(moved, name).toBeGreaterThan(0.2);
      expect(model.worker!.object.rotation.y, name).toBeCloseTo(turn);
      expect(shown(), name).toEqual(atRest);
    }
  });

  it("shows a failure in the body and with a sign, and holds one pose when motion is reduced", () => {
    const model = agentModel("order");
    model.move(0, "failed", false, true);
    expect(model.worker!.head.rotation.z).toBeGreaterThan(0.4);
    model.move(0, "working", false, true);
    const pose = model.worker!.head.rotation.toArray();
    model.move(5, "working", false, true);
    expect(model.worker!.head.rotation.toArray()).toEqual(pose);
  });
});
