import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  outputDir: './test-results/playwright',
  workers: 1,
  timeout: 90000,
  expect: { timeout: 12000 },
  reporter: 'list',
})
