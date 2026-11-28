import { defineConfig } from "@playwright/test";

/**
 * End-to-end smoke tests against a running `bun run dev` (they need the API,
 * seed data and mock carriers). Uses the installed Google Chrome so no
 * browser download is required; set PW_CHROMIUM_PATH to override.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: "*.spec.ts",
  timeout: 30_000,
  use: {
    baseURL: process.env.WEB_URL ?? "http://localhost:5310",
    ...(process.env.PW_CHROMIUM_PATH
      ? { launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH } }
      : { channel: "chrome" }),
  },
});
