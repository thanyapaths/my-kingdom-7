import { defineProject } from "vitest/config";
export default defineProject({
  test: { name: "shared", include: ["**/*.test.ts"], exclude: ["node_modules/**"] },
});
