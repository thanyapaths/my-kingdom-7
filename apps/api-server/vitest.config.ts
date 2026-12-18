import { defineProject } from "vitest/config";
export default defineProject({
  test: {
    name: "api-server",
    include: ["test/**/*.test.ts"],
    globalSetup: ["../../packages/db/test/globalSetup.ts"],
    // Integration tests share one test database.
    fileParallelism: false,
    testTimeout: 20000,
  },
});
