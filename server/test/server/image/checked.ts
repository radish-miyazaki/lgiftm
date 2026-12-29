// 片付ける前に要る、D1 が過去に戻されていないことを確かめた印を作る。
import assert from "node:assert/strict";
import { Result$isOk, Result$Ok$0 } from "../../../build/dev/javascript/server/gleam.mjs";
import {
  type Checked$,
  Comparison$isNotRewound,
  Comparison$NotRewound$checked,
  check,
} from "../../../build/dev/javascript/server/server/image/last_run.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";

const unused = async () => assert.fail();
const records: Bucket = {
  get: async () => ({ version: "", body: new Blob(["1"]).stream() }),
  put: async () => ({ etag: "", version: "", size: 1 }),
  head: unused,
  delete: unused,
  list: unused,
};

export async function createChecked(database: Database, now: number): Promise<Checked$> {
  await database.batch([database.prepare("UPDATE health SET last_run_at = 1 WHERE last_run_at = 0")]);
  const result = await check(database, records, now);
  const comparison = Result$isOk(result) && Result$Ok$0(result);
  assert.ok(comparison && Comparison$isNotRewound(comparison));
  return Comparison$NotRewound$checked(comparison);
}
