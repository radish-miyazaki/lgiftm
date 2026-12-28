// ビルドした Worker に要求を渡して、応答を確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../../build/dev/javascript/server/server/worker.ts";

const env = { VERSION: { id: "version-id", tag: "commit-sha", timestamp: "2026-12-27T00:00:00Z" } };
const request = (path: string, method = "GET") =>
  worker.fetch(new Request(`https://example.com${path}`, { method }), env);

test("動いているバージョンの ID と commit を返す", async () => {
  const response = await request("/api/version?a=1");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: "version-id", commit: "commit-sha" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("ほかの path と method には、本文のない 404 を返す", async () => {
  for (const response of [
    await request("/"),
    await request("/api/version", "POST"),
    await request("/api/measure/i/measure0000000000000000001.gif"),
  ]) {
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  }
});
