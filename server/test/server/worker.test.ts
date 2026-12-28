// ビルドした Worker に要求を渡して、応答を確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import * as entrypoints from "../../build/dev/javascript/server/server/worker.ts";

const { default: worker } = entrypoints;

// staging には bucket もあるが、いまはどの要求でも使わない
const env = {
  VERSION: { id: "version-id", tag: "commit-sha", timestamp: "2026-12-27T00:00:00Z" },
  IMAGES: new Proxy({}, { get: (_, name) => assert.fail(`bucket の ${String(name)} が呼ばれた`) }),
};
const request = (path: string, method = "GET") =>
  worker.fetch(new Request(`https://example.com${path}`, { method }), env);

test("動いているバージョンの ID と commit を返す", async () => {
  const response = await request("/api/version?a=1");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id: "version-id", commit: "commit-sha" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("ほかの path と method には、本文のない 404 を返す", async () => {
  for (const response of [await request("/"), await request("/api/version", "POST")]) {
    assert.equal(response.status, 404);
    assert.equal(await response.text(), "");
  }
});

test("測る入口は残っていない", async () => {
  const image = "/i/measure0000000000000000001.gif";
  for (const path of ["", image, `/try/copy${image}`, `/try/spin-apart${image}`]) {
    for (const method of ["GET", "HEAD", "PUT", "POST", "DELETE"]) {
      const target = `/api/measure${path}`;
      const response = await request(target, method);
      assert.equal(response.status, 404, `${method} ${target}`);
      // 測る入口が断るときの 404 には、このヘッダーがなかった
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", `${method} ${target}`);
      assert.equal(await response.text(), "");
    }
  }
  assert.deepEqual(Object.keys(entrypoints), ["default"]);
});
