import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { measure } from "../../build/dev/javascript/server/server/measure.ts";

const KEY = "test-key";
const SHA256 = createHash("sha256").update(KEY).digest("hex");
const PATH = "/i/measure0000000000000000001.gif";
const NAME = PATH.slice(1);
const PUT = `put ${NAME} image/gif`;
const GIF = Buffer.from(
  "47494638396110001000000000" +
    "21ff0b4e45545343415045322e300301000000" +
    "21f9040405000000" +
    "2c00000000100010000002024c01003b",
  "hex",
);

// 画像データの部分を増やして、1 回では読み切れない長さにする
const start = GIF.byteLength - 5;
const block = Uint8Array.from({ length: 256 }, (_, index) => (index === 0 ? 255 : index));
const LARGE = Buffer.concat([GIF.subarray(0, start), ...Array(600).fill(block), GIF.subarray(start)]);

// 読まれた分だけを渡す本文。読まれた長さを数える
function createBody(bytes: Uint8Array) {
  const counter = { read: 0 };
  const body = new ReadableStream({
    type: "bytes",
    pull(controller) {
      const part = Uint8Array.from(bytes.subarray(counter.read, counter.read + 10_000));
      counter.read += part.byteLength;
      if (part.byteLength > 0) return controller.enqueue(part);
      controller.close();
      controller.byobRequest?.respond(0);
    },
  });
  return { counter, body };
}

// Node には FixedLengthStream がない
Object.assign(globalThis, {
  FixedLengthStream: class extends TransformStream {
    constructor() {
      super();
    }
  },
});

function createBucket(fails = false) {
  const stored = new Map<string, Uint8Array>();
  const calls: string[] = [];
  // stream で渡されたときの、分かれ方
  const parts: number[] = [];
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
    parts,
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
    async put(key: string, value: Uint8Array | ReadableStream, options: { httpMetadata: { contentType: string } }) {
      record(`put ${key} ${options.httpMetadata.contentType}`);
      if (value instanceof Uint8Array) return void stored.set(key, value);
      const received: Uint8Array[] = [];
      for await (const part of value) {
        parts.push(part.byteLength);
        received.push(part);
      }
      stored.set(key, Buffer.concat(received));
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
  assert.deepEqual(bucket.calls, [PUT, `get ${NAME}`, `head ${NAME}`, `delete ${NAME}`, `get ${NAME}`]);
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

const tryPath = (name: string) => `/try/${name}${PATH}`;
const withBody = (body: BodyInit, length: number) => ({
  body,
  duplex: "half" as const,
  headers: { "x-measure-key": KEY, "content-length": String(length) },
});
const STORING = ["store-at-once", "store-stream", "store-parts"];

test("保存しない種類は、本文を最後まで読み、R2 に書かない", async () => {
  const bucket = createBucket();
  for (const name of ["receive", "check", "receive-at-once"]) {
    const { body, counter } = createBody(LARGE);
    assert.equal((await send(bucket, "POST", tryPath(name), withBody(body, LARGE.byteLength))).status, 204, name);
    assert.equal(counter.read, LARGE.byteLength, name);
  }
  assert.deepEqual(bucket.calls, []);
});

test("保存する種類は、受け取ったものを 1 回だけ書く", async () => {
  for (const name of STORING) {
    const bucket = createBucket();
    const init = withBody(createBody(LARGE).body, LARGE.byteLength);
    assert.equal((await send(bucket, "POST", tryPath(name), init)).status, 204, name);
    assert.deepEqual(bucket.calls, [PUT], name);
    assert.ok(LARGE.equals(bucket.stored.get(NAME)!), name);
    if (name === "store-parts") assert.deepEqual(bucket.parts, [65_536, 65_536, LARGE.byteLength - 2 * 65_536]);
  }
});

test("置いてある画像を、1 回読んで確かめる", async () => {
  const bucket = createBucket();
  for (const [bytes, status] of [
    [undefined, 400],
    [Buffer.from("text"), 400],
    [GIF, 204],
  ] as const) {
    if (bytes) bucket.stored.set(NAME, bytes);
    assert.equal((await send(bucket, "POST", tryPath("check-stored"))).status, status);
  }
  assert.deepEqual(bucket.calls, Array(3).fill(`get ${NAME}`));
});

test("GIF でないものを、確かめる種類は断る", async () => {
  const bucket = createBucket();
  const body = Buffer.from("text");
  for (const name of ["check", "store-at-once"]) {
    assert.equal((await send(bucket, "POST", tryPath(name), withBody(body, body.byteLength))).status, 400, name);
  }
  assert.deepEqual(bucket.calls, []);
});

test("長さがないか、上限を超える本文は、R2 に渡さない", async () => {
  const bucket = createBucket();
  for (const name of ["receive", "receive-at-once", ...STORING]) {
    assert.equal((await send(bucket, "POST", tryPath(name), withBody(GIF, 5_000_001))).status, 503, name);
    assert.equal((await send(bucket, "POST", tryPath(name), { body: GIF })).status, 503, name);
  }
  assert.deepEqual(bucket.calls, []);
});

test("途中で終わった本文と、R2 の失敗は 503 にする", async () => {
  for (const name of ["receive-at-once", "store-at-once"]) {
    const bucket = createBucket();
    const init = withBody(createBody(GIF).body, GIF.byteLength + 1);
    assert.equal((await send(bucket, "POST", tryPath(name), init)).status, 503, name);
    assert.deepEqual(bucket.calls, []);
  }
  for (const name of STORING) {
    const init = withBody(createBody(LARGE).body, LARGE.byteLength);
    assert.equal((await send(createBucket(true), "POST", tryPath(name), init)).status, 503, name);
  }
});

test("知らない種類、測定用でない ID、違う合言葉には 404 を返す", async () => {
  const bucket = createBucket();
  const paths = [tryPath("unknown"), "/try/store-stream/i/abcdefghijklmnopqrstuvwx01.gif", "/try/store-stream", PATH];
  for (const path of paths)
    assert.equal((await send(bucket, "POST", path, withBody(GIF, GIF.byteLength))).status, 404, path);
  const wrong = { body: GIF, headers: { "x-measure-key": "wrong", "content-length": String(GIF.byteLength) } };
  assert.equal((await send(bucket, "POST", tryPath("store-stream"), wrong)).status, 404);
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
