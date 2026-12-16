/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { defineConfig, loadEnv, type Plugin } from "vite";

// Writes dist/version.json: the build id (from the hashed file names, so it only changes when the
// screens change) and the server address. Electron reads it to find the server's newer screens,
// and the app compares it with the server's copy to know when to refresh.
function versionFile(apiBaseUrl: string): Plugin {
  return {
    name: "factory-version-file",
    apply: "build",
    generateBundle(_options, bundle) {
      const build = createHash("sha256").update(Object.keys(bundle).sort().join("\n")).digest("hex").slice(0, 12);
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build, apiBaseUrl }) });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
  return {
    plugins: [react(), versionFile((env.VITE_API_BASE_URL ?? "").replace(/\/$/, ""))],
    base: "./",
    server: { port: 5173, strictPort: true },
    build: { outDir: "dist", emptyOutDir: true },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./tests/setup.ts"],
      include: ["tests/**/*.test.{ts,tsx}", "src/**/*.test.{ts,tsx}"],
      css: false,
    },
  };
});
