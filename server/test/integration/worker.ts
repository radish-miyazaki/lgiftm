// cf build の結果を、Miniflare で動かす。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../server/build_output.ts";

const miniflare = start();
after(() => miniflare.dispose());

const get = (path: string) => miniflare.dispatchFetch(`https://example.com${path}`);

test("/api/ の下は、Worker が返す", async () => {
  const version = await get("/api/version");
  assert.equal(version.status, 200);
  assert.deepEqual(Object.keys(Object(await version.json())), ["id", "commit"]);

  const missing = await get("/api/none");
  assert.deepEqual([missing.status, await missing.text()], [404, ""]);
});

test("ほかのパスは、画面の HTML とヘッダーを返す", async () => {
  for (const path of ["/", "/none"]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /<div id="app">/, path);
    assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'none'/, path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
  }
});
