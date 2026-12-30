// R2 の代わりに、呼び出しを記録する偽の bucket を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { serve as serveImage } from "../../build/dev/javascript/server/server/delivery.mjs";
import type { ReadOnlyBucket as Bucket } from "../../build/dev/javascript/server/server/platform/r2.ts";

// 本物の bucket も渡せることを、型で確かめる
export const accept = (bucket: R2Bucket): Bucket => bucket;

const ID = "abcdefghijklmnopqrstuvwx01";
const KEY = `i/${ID}.gif`;
const ETAG = '"etag"';
// 配信では中身を読まないので、GIF の形でなくてよい
const IMAGE = Uint8Array.of(1, 2, 3);

// 本物の bucket は、引用符で囲んでいない値で例外を投げる
function hasEtag(headers: Headers) {
  const value = headers.get("if-none-match") ?? "";
  if (value !== "*" && !/^(W\/)?".*"$/.test(value)) throw new Error("invalid etag");
  return value === "*" || value.includes(ETAG);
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
  };
  return { bucket, calls, stored };
}

async function serve(path: string, init: RequestInit = {}, { empty = false, fails = false } = {}) {
  const { bucket, calls, stored } = createBucket(fails);
  if (!empty) stored.set(KEY, IMAGE);
  return { response: await serveImage(new Request(`https://example.com${path}`, init), bucket), calls };
}

test("保存した画像を返す", async () => {
  const { response, calls } = await serve(`/${KEY}`);
  assert.equal(response.status, 200);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), IMAGE);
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
    // 長い値も、ないものとして扱う
    [`/${KEY}`, { headers: { "if-none-match": Array(200).fill(ETAG).join() } }, {}, 200, [`get ${KEY}`]],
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
    assert.equal(length, init.method === "HEAD" && status === 200 ? String(IMAGE.byteLength) : undefined, name);
    if (status !== 200 || init.method === "HEAD") assert.equal(await response.text(), "", name);
  }
});

test("R2 から読めないときは、例外の文だけをログに書き、応答には何も入れない", async (t) => {
  const { mock: log } = t.mock.method(console, "error", () => {});
  for (const method of ["GET", "HEAD"]) {
    const { response } = await serve(`/${KEY}`, { method }, { fails: true });
    assert.equal(response.status, 503, method);
    assert.equal(await response.text(), "", method);
    assert.deepEqual(log.calls[0]?.arguments, ["R2 から画像を読めない", "Error: secret detail"], method);
    assert.equal(log.callCount(), 1, method);
    log.resetCalls();
  }
});
