import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";

/**
 * Vitest global setup for integration tests: points DATABASE_URL at TEST_DATABASE_URL and applies migrations.
 * Needs Postgres running (`pnpm db:up`).
 */
export default function setup() {
  config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set. Copy .env.example to .env and run `pnpm db:up`.");
  process.env.DATABASE_URL = url;
  execSync("pnpm exec prisma migrate deploy", {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
}
