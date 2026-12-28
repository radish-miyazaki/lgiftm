import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { measure } from "../../build/dev/javascript/server/server/measure.ts";

const KEY = "test-key";
const SHA256 = createHash("sha256").update(KEY).digest("hex");
const PATH = "/i/measure0000000000000000001.gif";
const NAME = PATH.slice(1);
const GIF = Buffer.from(
  "47494638396110001000000000" +
    "21ff0b4e45545343415045322e300301000000" +
    "21f9040405000000" +
    "2c00000000100010000002024c01003b",
  "hex",
);

function createBucket(fails = false) {
  const stored = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const record = (call: string) => {
    calls.push(call);
    if (fails) throw new Error("secret detail");
  };
  const find = (key: string) => {
    const bytes = stored.get(key);
    return bytes ? { httpEtag: '"etag"', size: bytes.byteLength } : null;
  };
  return {
    calls,
    stored,
    async get(key: string) {
      record(`get ${key}`);
      const image = find(key);
      return image && { ...image, body: new Blob([stored.get(key)!.slice()]).stream() };
    },
    async head(key: string) {
      record(`head ${key}`);
      return find(key);
    },
    async put(key: string, value: Uint8Array) {
      record(`put ${key}`);
      stored.set(key, value);
    },
    async delete(key: string) {
      record(`delete ${key}`);
      stored.delete(key);
    },
  };
}

function send(
  bucket: ReturnType<typeof createBucket> | undefined,
  method: string,
  path = PATH,
  init: RequestInit = {},
) {
  const headers = { "x-measure-key": KEY };
  const request = new Request(`https://example.com/api/measure${path}`, { method, headers, ...init });
  return measure(request, new URL(request.url).pathname.replace("/api/measure", ""), bucket, SHA256);
}

test("保存、配信、削除ができる", async () => {
  const bucket = createBucket();
  assert.equal((await send(bucket, "PUT", PATH, { body: GIF })).status, 204);
  const response = await send(bucket, "GET");
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), GIF);
  assert.equal((await send(bucket, "HEAD")).status, 200);
  assert.equal((await send(bucket, "DELETE")).status, 204);
  assert.equal((await send(bucket, "GET")).status, 404);
  assert.deepEqual(bucket.calls, [`put ${NAME}`, `get ${NAME}`, `head ${NAME}`, `delete ${NAME}`, `get ${NAME}`]);
});

test("合言葉が違えば、bucket に触らず 404 を返す", async () => {
  const bucket = createBucket();
  for (const headers of [{}, { "x-measure-key": "" }, { "x-measure-key": "wrong" }, { "x-measure-key": SHA256 }]) {
    for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
      assert.equal((await send(bucket, method, PATH, { headers })).status, 404);
    }
  }
  assert.deepEqual(bucket.calls, []);
});

test("bucket がなければ、合言葉が合っていても 404 を返す", async () => {
  assert.equal((await send(undefined, "GET")).status, 404);
});

test("GIF でないものは保存せず、測定用でない ID には保存も削除もしない", async () => {
  const bucket = createBucket();
  assert.equal((await send(bucket, "PUT", PATH, { body: "text" })).status, 400);
  const other = "/i/abcdefghijklmnopqrstuvwx01.gif";
  assert.equal((await send(bucket, "PUT", other, { body: GIF })).status, 404);
  assert.equal((await send(bucket, "DELETE", other)).status, 404);
  assert.deepEqual(bucket.calls, []);
});

test("bucket の失敗は 503 にし、理由を応答に出さない", async () => {
  for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
    const response = await send(createBucket(true), method, PATH, method === "PUT" ? { body: GIF } : {});
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "");
    assert.doesNotMatch(JSON.stringify([...response.headers]), /secret/);
  }
});
