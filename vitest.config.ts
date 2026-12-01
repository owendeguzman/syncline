import { defineConfig } from "vitest/config";

// Unit tests cover the pure logic in worker/lib, so a plain Node environment is enough.
export default defineConfig({
  test: { include: ["worker/**/*.test.ts"], environment: "node" },
});
