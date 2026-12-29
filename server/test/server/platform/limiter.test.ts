import assert from "node:assert/strict";
import { test } from "node:test";
import {
  count,
  Decision$Allowed,
  Decision$Exceeded,
  Decision$Unknown,
} from "../../../build/dev/javascript/server/server/platform/limiter.mjs";
import type { Limiter } from "../../../build/dev/javascript/server/server/platform/limiter.ts";

test("キーを渡して 1 回数え、結果と例外を値に直す", async () => {
  const keys: string[] = [];
  const run = (limit: () => ReturnType<Limiter["limit"]>) =>
    count({ limit: ({ key }) => (keys.push(key), limit()) }, "a");
  assert.deepEqual(await run(async () => ({ success: true })), Decision$Allowed());
  assert.deepEqual(await run(async () => ({ success: false })), Decision$Exceeded());
  const unknown = Decision$Unknown("Error: 数えられない");
  assert.deepEqual(await run(() => Promise.reject(new Error("数えられない"))), unknown);
  const fail = () => {
    throw new Error("数えられない");
  };
  assert.deepEqual(await run(fail), unknown);
  assert.deepEqual(keys, ["a", "a", "a", "a"]);
});
