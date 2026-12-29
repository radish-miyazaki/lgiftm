// 画像の Worker の入口に要求を渡して、応答を確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { createConfirm } from "../../../tools/deploy/confirm.ts";
import * as entrypoints from "../../build/dev/javascript/server/server/image_worker.ts";
import type { ReadOnlyBucket as Bucket } from "../../build/dev/javascript/server/server/platform/r2.ts";

const { default: worker } = entrypoints;

const VERSION = { id: "version-id", tag: "commit-sha", timestamp: "2026-12-28T00:00:00Z" };
const KEY = "i/abcdefghijklmnopqrstuvwx01.gif";

const missing: Bucket = { get: async () => null, head: async () => null };
const unused: Bucket = {
  get: () => assert.fail("get が呼ばれた"),
  head: () => assert.fail("head が呼ばれた"),
};

test("保存した画像を、バージョンの ID を付けて返す", async () => {
  const keys: string[] = [];
  const bucket: Bucket = {
    ...unused,
    async get(key) {
      keys.push(key);
      return { httpEtag: '"etag"', size: 3, body: new Blob([Uint8Array.of(1, 2, 3)]).stream() };
    },
  };
  const response = await worker.fetch(new Request(`https://example.com/${KEY}`), { IMAGES: bucket, VERSION });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/gif");
  assert.equal(response.headers.get("x-version"), "version-id");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(1, 2, 3));
  assert.deepEqual(keys, [KEY]);
});

test("画像がなければ、本文のない 404 を返す", async () => {
  const response = await worker.fetch(new Request(`https://example.com/${KEY}`), { IMAGES: missing, VERSION });
  assert.deepEqual([response.status, response.headers.get("cache-control")], [404, "no-store"]);
  assert.equal(await response.text(), "");
});

test("R2 から読めないときの 503 にも、バージョンの ID を付ける", async (t) => {
  t.mock.method(console, "error", () => {});
  const failing: Bucket = { ...unused, get: () => Promise.reject(new Error("R2 の失敗")) };
  const response = await worker.fetch(new Request(`https://example.com/${KEY}`), { IMAGES: failing, VERSION });
  assert.deepEqual([response.status, response.headers.get("x-version")], [503, "version-id"]);
});

test("デプロイの後の確認は、R2 を読まずに、バージョンの違いを見分ける", async () => {
  const paths: string[] = [];
  const confirm = createConfirm({
    origin: "https://example.com",
    worker: { name: "image", kind: "image" },
    key: undefined,
    async fetch(input, init) {
      const { url, headers } = new Request(input, init);
      paths.push(new URL(url).pathname);
      return worker.fetch(new Request(url, { headers }), { IMAGES: unused, VERSION });
    },
    wait: async () => {},
  });
  await confirm({ id: "version-id" }, "direct");
  await confirm({ id: "version-id" }, "public");
  assert.equal(paths.length, 2);
  await assert.rejects(confirm({ id: "other" }, "public"), /違うバージョン/);
});

test("公開している入口は 1 つだけ", () => {
  assert.deepEqual(Object.keys(entrypoints), ["default"]);
});
