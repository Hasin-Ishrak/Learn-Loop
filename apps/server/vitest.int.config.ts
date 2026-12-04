import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Same SWC setup as the unit config: integration tests boot Nest, which
  // needs decorator metadata (esbuild cannot emit it).
  plugins: [
    swc.vite({
      jsc: {
        target: "es2022",
        parser: { syntax: "typescript", decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: {
    environment: "node",
    include: ["src/**/*.int.test.ts"],
    globalSetup: ["./vitest.global-setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // One Postgres + one Redis container per run, shared by every file.
    fileParallelism: false,
  },
});
