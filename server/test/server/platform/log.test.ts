import assert from "node:assert/strict";
import { test } from "node:test";
import { error } from "../../../build/dev/javascript/server/server/platform/log.mjs";

test("メッセージの後に、詳細をログに書く", (t) => {
  const { mock } = t.mock.method(console, "error", () => {});
  error("message", "detail");
  assert.deepEqual(
    mock.calls.map((call) => call.arguments),
    [["message", "detail"]],
  );
});
