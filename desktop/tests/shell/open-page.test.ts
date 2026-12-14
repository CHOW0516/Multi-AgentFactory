import { describe, expect, it } from "vitest";
import { openPageFor } from "../../src/global/chat/open-page";

describe("openPageFor", () => {
  it("names the order and tab on an order page", () => {
    expect(openPageFor("/orders/abc", "?stage=materials&guide=1")).toEqual({ title: "Order", order_id: "abc", stage: "materials" });
    expect(openPageFor("/orders/abc", "")).toEqual({ title: "Order", order_id: "abc", stage: undefined });
  });
  it("names other pages and skips unknown ones", () => {
    expect(openPageFor("/", "")).toEqual({ title: "Factory floor" });
    expect(openPageFor("/orders", "")).toEqual({ title: "Orders" });
    expect(openPageFor("/agent-chat", "")).toEqual({ title: "Agent Chat" });
    expect(openPageFor("/unrecognized", "")).toBeNull();
  });
});
