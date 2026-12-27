import assert from "node:assert/strict";
import { test } from "node:test";
import { checkMigrations } from "./migrations.ts";

test("SQL のファイルを拒否する", () => {
  assert.equal(checkMigrations(["server/migrations/0001_init.sql", "a/B.SQL", "a/sql.ts"]).length, 2);
});
