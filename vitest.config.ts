import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["packages/*", "apps/*", "tools/*"],
    // api-server and game-server integration tests share one test database, so files run one at a time.
    fileParallelism: false,
  },
});
