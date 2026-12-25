import { defineConfig, devices } from "@playwright/test";

/** Runs against the built page (`pnpm build` first) and the stand-ins in dev/. */
export default defineConfig({
  testDir: "e2e",
  timeout: 45_000,
  forbidOnly: Boolean(process.env["CI"]),
  reporter: process.env["CI"] ? [["list"], ["github"]] : [["list"]],
  use: { locale: "en-US", timezoneId: "Asia/Bangkok", trace: "retain-on-failure" },
  projects: [
    { name: "phone", use: { ...devices["iPhone 15"] } },
    { name: "tablet", use: { ...devices["iPad (gen 7) landscape"] } },
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
  ],
});
