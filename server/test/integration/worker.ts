// cf build の結果を、Miniflare で動かす。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { Miniflare } from "miniflare";

const OUTPUT = join(import.meta.dirname, "../../../.cloudflare/output/v1/workers/default");
const config = JSON.parse(readFileSync(join(OUTPUT, "worker.config.json"), "utf8"));
const contents = readFileSync(join(OUTPUT, "bundle/index.js"), "utf8");
const miniflare = new Miniflare({
  workers: [
    {
      config: {
        ...config,
        manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents } } },
        assets: { ...config.assets, directory: join(OUTPUT, "assets"), hasUserWorker: true },
      },
    },
  ],
});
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
