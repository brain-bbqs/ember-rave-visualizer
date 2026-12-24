import { defineConfig } from "vitest/config";
import { createVitestConfig } from "@brain-bbqs/config/vitest";

// The live checks in tests/live, run against the real sites the app and its documents link to. Kept
// out of the default `npm test` glob because they depend on the network and on sites this repo does
// not control; .github/workflows/daily_live_checks.yml runs them once a day. Retries, half a minute
// apart, absorb a passing network hiccup, so an email means a check kept failing.
export default defineConfig(
  createVitestConfig({
    rootDir: new URL("..", import.meta.url),
    environment: "node",
    include: ["tests/live/**/*.test.ts"],
    overrides: { test: { testTimeout: 120_000, retry: { count: 2, delay: 30_000 } } },
  }),
);
