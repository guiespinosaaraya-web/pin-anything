import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only our own tests: fixture projects under test/fixtures/ contain their own *.test.js files.
    include: ["test/**/*.test.ts"],
  },
});
