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
});
