// R2 の代わりに、呼び出しを記録する偽の bucket を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "../../build/dev/javascript/core/core/image_id.mjs";
import { Result$isOk, Result$Error$0, Result$Ok$0 } from "../../build/dev/javascript/server/gleam.mjs";
import { frame_count } from "../../build/dev/javascript/server/server/gif.mjs";
import { type Bucket, serveImage, storeGif } from "../../build/dev/javascript/server/server/image_storage.ts";
import {
  UploadError$isInvalidGif,
  UploadError$isInvalidSize,
} from "../../build/dev/javascript/server/server/upload.mjs";

// 本物の bucket も渡せることを、型で確かめる
export const accept = (bucket: R2Bucket): Bucket => bucket;

const ID = "abcdefghijklmnopqrstuvwx01";
const KEY = `i/${ID}.gif`;
const ETAG = '"etag"';
const MAX = 5_000_000;

// 本物の bucket は、引用符で囲んでいない値で例外を投げる
function hasEtag(headers: Headers) {
  const value = headers.get("if-none-match") ?? "";
  if (value !== "*" && !/^(W\/)?".*"$/.test(value)) throw new Error("invalid etag");
  return value === "*" || value.includes(ETAG);
}

async function findError(result: ReturnType<typeof storeGif>) {
  const value = await result;
  return Result$isOk(value) ? undefined : Result$Error$0(value);
}

const GIF = Uint8Array.of(
  ...new TextEncoder().encode("GIF89a"),
  ...[16, 0, 16, 0, 0, 0, 0],
  ...[0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0],
  ...[0x21, 0xf9, 4, 4, 5, 0, 0, 0],
  ...[0x2c, 0, 0, 0, 0, 16, 0, 16, 0, 0, 2, 2, 0x4c, 1, 0],
  0x3b,
);

// 中身の位置がずれたら気づけるように、画像データを場所ごとに違う値で埋める
function createLargeGif() {
  const blocks = 600;
  const start = GIF.length - 5;
  const bytes = new Uint8Array(GIF.length + blocks * 256);
  bytes.set(GIF.subarray(0, start));
  for (let block = 0; block < blocks; block++) {
    const offset = start + block * 256;
    bytes[offset] = 255;
    for (let index = 1; index < 256; index++) bytes[offset + index] = (block * 7 + index) % 251;
  }
  bytes.set(GIF.subarray(start), start + blocks * 256);
  return bytes;
}

function createBucket(fails = false) {
  const stored = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const record = (call: string) => {
    calls.push(call);
    if (fails) throw new Error("secret detail");
  };
  const bucket: Bucket = {
    async get(key, options) {
      record(`get ${key}`);
      const bytes = stored.get(key);
      if (!bytes) return null;
      const image = { httpEtag: ETAG, size: bytes.byteLength };
      const isSame = options ? hasEtag(options.onlyIf) : false;
      return isSame ? image : { ...image, body: new Blob([bytes.slice()]).stream() };
    },
    async head(key) {
      record(`head ${key}`);
      const bytes = stored.get(key);
      return bytes ? { httpEtag: ETAG, size: bytes.byteLength } : null;
    },
    async put(key, value, { httpMetadata }) {
      record(`put ${key} ${httpMetadata.contentType}`);
      stored.set(key, value);
    },
  };
  return { bucket, calls, stored };
}

function createId() {
  const id = parse(ID);
  assert(Result$isOk(id));
  const value = Result$Ok$0(id);
  assert(value);
  return value;
}

// chunks を順に流し、流した数と、途中でやめたかを記録する。
// Uint8Array を Request に直接渡すと、Node では大きい本文を min 付きで読めないので、stream にする
function upload(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  let read = 0;
  let isCanceled = false;
  const body = new ReadableStream({
    type: "bytes",
    pull(controller: ReadableByteStreamController) {
      const chunk = chunks[read];
      if (chunk) {
        read++;
        // enqueue は渡した buffer を使えなくするので、写しを渡す
        controller.enqueue(chunk.slice());
      } else {
        controller.close();
        controller.byobRequest?.respond(0);
      }
    },
    cancel() {
      isCanceled = true;
    },
  });
  // Node では、stream を送るときに duplex が要る
  const init = { method: "POST", body, headers, duplex: "half" };
  return { request: new Request("https://example.com/", init), read: () => read, isCanceled: () => isCanceled };
}

test("分かれて届いた GIF を、つなげて保存する", async () => {
  const { bucket, calls, stored } = createBucket();
  const { request } = upload([GIF.subarray(0, 1), GIF.subarray(1, 40), GIF.subarray(40)]);
  const result = await storeGif(request, bucket, createId());
  assert(Result$isOk(result));
  const gif = Result$Ok$0(result);
  assert(gif);
  assert.equal(frame_count(gif), 1);
  assert.deepEqual(calls, [`put ${KEY} image/gif`]);
  assert.deepEqual(stored.get(KEY), GIF);
});

test("何回にも分けて読む大きさの GIF を、そのまま保存する", async () => {
  const gif = createLargeGif();
  const { bucket, stored } = createBucket();
  const chunks = [0, 1, 2, 3].map((index) => gif.subarray(index * 40_000, (index + 1) * 40_000));
  assert.equal(await findError(storeGif(upload(chunks).request, bucket, createId())), undefined);
  assert.deepEqual(stored.get(KEY), gif);
});

test("GIF でないものと、空の本文は保存しない", async () => {
  const { bucket, calls } = createBucket();
  const { request } = upload([new TextEncoder().encode("<svg></svg>")]);
  assert(UploadError$isInvalidGif(await findError(storeGif(request, bucket, createId()))));
  const empty = new Request("https://example.com/", { method: "POST" });
  assert(UploadError$isInvalidSize(await findError(storeGif(empty, bucket, createId()))));
  assert.deepEqual(calls, []);
});

test("長すぎる本文は、残りを読まずに断る", async () => {
  const { bucket, calls } = createBucket();
  const chunk = new Uint8Array(1_000_000);
  // Content-Length がない場合と、実際より短い場合
  for (const headers of [{}, { "content-length": "100" }]) {
    const { request, read, isCanceled } = upload(new Array<Uint8Array>(20).fill(chunk), headers);
    assert(UploadError$isInvalidSize(await findError(storeGif(request, bucket, createId()))));
    assert.equal(read(), MAX / chunk.byteLength + 1);
    assert(isCanceled());
  }
  const { request, read } = upload([chunk], { "content-length": String(MAX + 1) });
  assert(UploadError$isInvalidSize(await findError(storeGif(request, bucket, createId()))));
  assert.equal(read(), 0);
  assert.deepEqual(calls, []);
});

test("保存に失敗したら、成功を返さない", async () => {
  await assert.rejects(storeGif(upload([GIF]).request, createBucket(true).bucket, createId()));
});

async function serve(path: string, init: RequestInit = {}, { empty = false, fails = false } = {}) {
  const { bucket, calls, stored } = createBucket(fails);
  if (!empty) stored.set(KEY, GIF);
  return { response: await serveImage(new Request(`https://example.com${path}`, init), bucket), calls };
}

test("保存した GIF を返す", async () => {
  const { response, calls } = await serve(`/${KEY}`);
  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), GIF);
  assert.deepEqual(calls, [`get ${KEY}`]);
});

const IMAGE_HEADERS = {
  "cache-control": "public, max-age=86400",
  "content-security-policy": "default-src 'none'; sandbox",
  "content-type": "image/gif",
  etag: ETAG,
  "x-content-type-options": "nosniff",
};
const EMPTY_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

test("URL、メソッド、ヘッダーごとに、返す状態と呼ぶ処理を決める", async () => {
  const etag = { headers: { "if-none-match": ETAG } };
  const range = { headers: { range: "bytes=0-9" } };
  const cases: [string, RequestInit, { empty?: boolean; fails?: boolean }, number, string[]][] = [
    [`/${KEY}`, etag, {}, 304, [`get ${KEY}`]],
    [`/${KEY}`, { headers: { "if-none-match": '"other"' } }, {}, 200, [`get ${KEY}`]],
    ...["*", `W/${ETAG}`, `"other", ${ETAG}`, `"a,b",W/"c" , W/${ETAG}`].map((value): (typeof cases)[number] => [
      `/${KEY}`,
      { headers: { "if-none-match": value } },
      {},
      304,
      [`get ${KEY}`],
    ]),
    // 形の崩れた値は、ないものとして扱う
    ...["etag", ",", '"etag', `${ETAG},`, `${ETAG} ${ETAG}`, "W/", "é", ""].map((value): (typeof cases)[number] => [
      `/${KEY}`,
      { headers: { "if-none-match": value } },
      {},
      200,
      [`get ${KEY}`],
    ]),
    [`/${KEY}`, range, {}, 200, [`get ${KEY}`]],
    [`/${KEY}`, {}, { empty: true }, 404, [`get ${KEY}`]],
    [`/${KEY}`, {}, { fails: true }, 503, [`get ${KEY}`]],
    [`/${KEY}`, { method: "HEAD" }, {}, 200, [`head ${KEY}`]],
    [`/${KEY}`, { method: "HEAD" }, { empty: true }, 404, [`head ${KEY}`]],
    [`/${KEY}`, { method: "HEAD" }, { fails: true }, 503, [`head ${KEY}`]],
    [`/${KEY}`, { method: "POST" }, {}, 404, []],
    [`/${KEY}?a=1`, {}, {}, 404, []],
    [`/${KEY}?a=1`, { method: "HEAD" }, {}, 404, []],
    ["/i/short.gif", {}, {}, 404, []],
  ];
  for (const [path, init, state, status, expected] of cases) {
    const { response, calls } = await serve(path, init, state);
    const name = `${init.method ?? "GET"} ${path} ${status}`;
    assert.equal(response.status, status, name);
    assert.deepEqual(calls, expected, name);
    const { "content-length": length, ...headers } = Object.fromEntries(response.headers);
    assert.deepEqual(headers, status < 400 ? IMAGE_HEADERS : EMPTY_HEADERS, name);
    assert.equal(length, init.method === "HEAD" && status === 200 ? String(GIF.byteLength) : undefined, name);
    if (status !== 200 || init.method === "HEAD") assert.equal(await response.text(), "", name);
  }
});
