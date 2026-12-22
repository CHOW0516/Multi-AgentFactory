import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no object URL implementation. Keep previews local to the test document.
if (!URL.createObjectURL) URL.createObjectURL = () => "blob:test/" + crypto.randomUUID();
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
