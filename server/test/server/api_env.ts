// API の Worker に渡す binding の、代わりの値。
import type { Database } from "../../build/dev/javascript/server/server/platform/d1.ts";
import type { Limiter } from "../../build/dev/javascript/server/server/platform/limiter.ts";

export const ORIGIN = "https://screen.example";
export const REDIRECT_URI = `${ORIGIN}/api/auth/callback`;

const fail = () => {
  throw new Error("D1 につながらない");
};
export const BROKEN_DATABASE: Database = { prepare: () => ({ bind: fail }), batch: fail };

const LIMITER: Limiter = { limit: async () => ({ success: true }) };

export const createEnv = (database: Database) => ({
  VERSION: { id: "version-id", tag: "commit-sha", timestamp: "2026-12-27T00:00:00Z" },
  ORIGIN,
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  DATABASE: database,
  LOGIN_LIMITER: LIMITER,
});
