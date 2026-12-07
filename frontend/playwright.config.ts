import { existsSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.INVENTREE_URL || 'http://localhost:8080';

// On Arch/Linux desktops with system Chromium installed, reuse /usr/bin/chromium
// cleanly unless overridden via PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH or running in CI.
const systemChromium =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (!process.env.CI && existsSync('/usr/bin/chromium')
    ? '/usr/bin/chromium'
    : undefined);

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  expect: {
    timeout: 10_000
  },
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    launchOptions: systemChromium
      ? { executablePath: systemChromium }
      : undefined
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: { ...devices['Desktop Chrome'] }
    },
    {
      name: 'chromium-tablet',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1080, height: 810 },
        hasTouch: true,
        isMobile: true
      }
    }
  ]
});
