// cf build で作った画像の Worker を、Miniflare で動かす。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../server/build_output.ts";

const miniflare = start("lgiftm-img-staging");
after(() => miniflare.dispose());

const KEY = "i/abcdefghijklmnopqrstuvwx01.gif";
const get = (path: string, method = "GET", headers: Record<string, string> = {}) =>
  miniflare.dispatchFetch(`https://example.com${path}`, { method, headers });

test("R2 にある画像を返し、同じ ETag の要求には 304 を返す", async () => {
  const { IMAGES: images } = await miniflare.getBindings<{ IMAGES: R2Bucket }>();
  const bytes = Uint8Array.of(1, 2, 3);
  await images.put(KEY, bytes);

  const response = await get(`/${KEY}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/gif");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);

  const head = await get(`/${KEY}`, "HEAD");
  assert.deepEqual([head.status, head.headers.get("content-length"), await head.text()], [200, "3", ""]);

  const etag = response.headers.get("etag");
  assert.ok(etag);
  const cached = await get(`/${KEY}`, "GET", { "if-none-match": etag });
  assert.deepEqual([cached.status, await cached.text()], [304, ""]);
  assert.ok(cached.headers.get("x-version"));
});

test("ほかの URL には、画面を返さず、バージョンの ID を付けた 404 を返す", async () => {
  for (const path of ["/", "/index.html", "/api/version", `/i/${"X".repeat(26)}.gif`]) {
    const response = await get(path);
    assert.deepEqual([response.status, await response.text()], [404, ""], path);
    assert.ok(response.headers.get("x-version"), path);
  }
});
