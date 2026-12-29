// 日時の書き方。
import assert from "node:assert/strict";
import { test } from "node:test";
import { format } from "../../../build/dev/javascript/client/client/platform/local_time.mjs";

test("ブラウザの時間帯で、分だけを 2 桁にして書く", () => {
  const seconds = Date.UTC(2026, 11, 31, 15, 5, 59) / 1000;
  for (const [zone, expected] of [
    ["Asia/Tokyo", "2027/1/1 0:05"],
    ["UTC", "2026/12/31 15:05"],
    ["America/New_York", "2026/12/31 10:05"],
  ] as const) {
    process.env["TZ"] = zone;
    assert.equal(format(seconds), expected, zone);
  }
});

test("Date で表せない日時は、数字を出さない", () => {
  assert.equal(format(8_640_000_000_001), "日時不明");
});
