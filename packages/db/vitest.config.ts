import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Integration tests use a separate config that starts containers.
    exclude: [...configDefaults.exclude, "**/*.int.test.ts"],
    passWithNoTests: true,
  },
});
