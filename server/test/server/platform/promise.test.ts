import assert from "node:assert/strict";
import { test } from "node:test";
import { attempt, rescue, resolve } from "../../../build/dev/javascript/server/server/platform/promise.mjs";

test("例外を、stack を除いた文にして値に直す", async () => {
  const convert = (reason: string) => `直した: ${reason}`;
  assert.equal(await rescue(resolve("値"), convert), "値");
  assert.equal(await rescue(Promise.reject(new TypeError("失敗")), convert), "直した: TypeError: 失敗");
});

test("attempt は、すぐに出た例外も、途中の例外も値に直す", async () => {
  const convert = (reason: string) => `直した: ${reason}`;
  const fail = () => {
    throw new TypeError("失敗");
  };
  assert.equal(await attempt(() => resolve("値"), convert), "値");
  assert.equal(await attempt(async () => fail(), convert), "直した: TypeError: 失敗");
  assert.equal(await attempt(fail, convert), "直した: TypeError: 失敗");
});
