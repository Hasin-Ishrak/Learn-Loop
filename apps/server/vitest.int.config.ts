import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.int.test.ts"],
    globalSetup: ["./vitest.global-setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // One Redis container per run, shared by every integration test file.
    fileParallelism: false,
  },
});
