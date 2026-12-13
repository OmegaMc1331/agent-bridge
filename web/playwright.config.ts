import { defineConfig, devices } from "@playwright/test";

const channel = process.env.PLAYWRIGHT_CHANNEL || undefined;

export default defineConfig({
  testDir: "e2e",
  // The liveness scenarios wait out the daemon's real thresholds for several minutes, and the renderer
  // scenarios lose WebGL contexts on purpose; the qualification workflows run them with
  // AGENT_BRIDGE_E2E_LIVENESS=1 and AGENT_BRIDGE_E2E_RENDERER=1; the keyboard walk-through of the final
  // qualification with AGENT_BRIDGE_E2E_KEYBOARD=1.
  testIgnore: [
    ...(process.env.AGENT_BRIDGE_E2E_LIVENESS ? [] : ["**/liveness.spec.ts"]),
    ...(process.env.AGENT_BRIDGE_E2E_RENDERER ? [] : ["**/renderer.spec.ts"]),
    ...(process.env.AGENT_BRIDGE_E2E_KEYBOARD ? [] : ["**/keyboard.spec.ts"]),
  ],
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1440, height: 900 } },
    },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } } },
    // WebKit's engine, as Playwright builds it; not Safari.
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
  ],
});
