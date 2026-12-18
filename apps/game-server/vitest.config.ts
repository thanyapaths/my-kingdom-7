import { defineProject } from "vitest/config";
export default defineProject({
  test: {
    name: "game-server",
    include: ["test/**/*.test.ts"],
    globalSetup: ["../../packages/db/test/globalSetup.ts"],
    fileParallelism: false,
    testTimeout: 20000,
  },
});
