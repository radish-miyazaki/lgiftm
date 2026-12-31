// R2 の代わりに、呼び出しを記録する偽の bucket を使う。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { Result$Error$0, Result$isOk, Result$Ok$0 } from "../../build/dev/javascript/server/gleam.mjs";
import { frame_count, height, width } from "../../build/dev/javascript/server/server/image/gif.mjs";
import {
  checkRange,
  type PublicBucket,
  publish,
  type Steps,
  storeGif,
  type UploadBucket,
  UploadError$isImageExists,
  UploadError$isInvalidGif,
  UploadError$isInvalidSize,
  UploadError$isSizeMismatch,
} from "./image_upload.ts";

// 本物の bucket も渡せることを、型で確かめる
export const acceptUploads = (bucket: R2Bucket): UploadBucket => bucket;
export const acceptImages = (bucket: R2Bucket): PublicBucket => bucket;

const KEY = "i/abcdefghijklmnopqrstuvwx01.gif";
const RANGE_BYTES = 1024 * 1024;

const HEAD = [
  ...new TextEncoder().encode("GIF89a"),
  ...[16, 0, 16, 0, 0, 0, 0],
  ...[0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0],
];
// 4 色のカラーテーブル
const COLORS = Array(12).fill(0);
const FRAME = [
  ...[0x21, 0xf9, 4, 4, 5, 0, 0, 0],
  ...[0x2c, 0, 0, 0, 0, 16, 0, 16, 0, 0x81, ...COLORS, 2, 2, 0x4c, 1, 0],
];
const GIF = Uint8Array.of(...HEAD, ...FRAME, ...FRAME, 0x3b);

// 2 つ目のコマの画像データが 3 つの範囲にまたがる GIF。中身の位置がずれたら気づけるように、場所ごとに違う値で埋める
function createLargeGif() {
  const blocks = 10_000;
  const data = new Uint8Array(blocks * 256);
  for (let block = 0; block < blocks; block++) {
    data[block * 256] = 255;
    for (let index = 1; index < 256; index++) data[block * 256 + index] = (block * 7 + index) % 251;
  }
  const start = HEAD.length + FRAME.length * 2 - 4;
  const bytes = new Uint8Array(GIF.length + data.length);
  bytes.set(GIF.subarray(0, start));
  bytes.set(data, start);
  bytes.set(GIF.subarray(start), start + data.length);
  return bytes;
}
const LARGE_GIF = createLargeGif();

// 同じ大きさで、中身だけが違う GIF
const OTHER_GIF = GIF.slice();
OTHER_GIF[HEAD.length + 4] = 6;

const describe = (bytes: Uint8Array) => ({
  etag: createHash("md5").update(bytes).digest("hex"),
  size: bytes.byteLength,
});
const read = async (body: ReadableStream) => new Uint8Array(await new Response(body).arrayBuffer());
// R2 と同じように、少しずつ分けて渡す
function stream(bytes: Uint8Array) {
  let at = 0;
  return new ReadableStream({
    type: "bytes",
    pull(controller: ReadableByteStreamController) {
      if (at < bytes.length) {
        controller.enqueue(bytes.slice(at, at + 40_000));
        at += 40_000;
      } else {
        controller.close();
        controller.byobRequest?.respond(0);
      }
    },
  });
}

type State = {
  // 公開用の bucket に、前からある画像
  existing?: Uint8Array;
  // 失敗させる呼び出しの、始まりの文字
  fails?: string;
  // この呼び出しの前に、検査前の画像を替えるか消す
  change?: { before: string; to: Uint8Array | undefined };
};

function createStore({ existing, fails, change }: State = {}) {
  const uploaded = new Map<string, Uint8Array>();
  let version = 0;
  const published = new Map<string, Uint8Array>(existing && [[KEY, existing]]);
  const calls: string[] = [];
  const record = (call: string) => {
    calls.push(call);
    if (change && call.startsWith(change.before)) {
      if (change.to) uploaded.set(KEY, change.to);
      else uploaded.delete(KEY);
      version++;
    }
    if (fails && call.startsWith(fails)) throw new Error("R2 の失敗");
  };
  const uploads: UploadBucket = {
    async put(key, value, { httpMetadata }) {
      record(`uploads.put ${key} ${httpMetadata.contentType}`);
      const bytes = await read(value);
      uploaded.set(key, bytes);
      return { ...describe(bytes), version: String(++version) };
    },
    async get(key, { onlyIf, range }) {
      record(`uploads.get ${key} ${range ? `${range.offset}+${range.length}` : "all"}`);
      const bytes = uploaded.get(key);
      if (!bytes) return null;
      if (describe(bytes).etag !== onlyIf.etagMatches) return { version: String(version) };
      return {
        version: String(version),
        body: stream(range ? bytes.subarray(range.offset, range.offset + range.length) : bytes),
      };
    },
    async delete(key) {
      record(`uploads.delete ${key}`);
      uploaded.delete(key);
    },
  };
  const images: PublicBucket = {
    async put(key, value, { httpMetadata, onlyIf }) {
      record(`images.put ${key} ${httpMetadata.contentType}`);
      assert.deepEqual([...onlyIf], [["if-none-match", "*"]]);
      if (published.has(key)) return null;
      const bytes = await read(value);
      published.set(key, bytes);
      return describe(bytes);
    },
    async head(key) {
      record(`images.head ${key}`);
      const bytes = published.get(key);
      return bytes ? describe(bytes) : null;
    },
  };
  // Worker を呼ぶときと同じように、渡す値と返す値を複製する
  const steps: Steps = {
    checkRange: async (...args) => structuredClone(await checkRange(uploads, ...structuredClone(args))),
    publish: async (...args) => publish(uploads, images, ...structuredClone(args)),
  };
  const store = (bytes: Uint8Array, size = bytes.byteLength) =>
    storeGif({ body: stream(bytes), size, key: KEY, uploads, images, steps });
  return { store, calls, uploaded, published };
}

async function findError(result: ReturnType<typeof storeGif>) {
  const value = await result;
  return Result$isOk(value) ? undefined : Result$Error$0(value);
}

const PUT_UPLOAD = `uploads.put ${KEY} image/gif`;
const CHECK_ALL = `uploads.get ${KEY} 0+${GIF.length}`;
const READ_ALL = `uploads.get ${KEY} all`;
const PUT_IMAGE = `images.put ${KEY} image/gif`;
const HEAD_IMAGE = `images.head ${KEY}`;
const DELETE_UPLOAD = `uploads.delete ${KEY}`;

test("確かめてから公開用に写し、検査前の画像を消す", async () => {
  const { store, calls, uploaded, published } = createStore();
  const result = await store(GIF);
  assert(Result$isOk(result));
  const gif = Result$Ok$0(result);
  assert(gif);
  assert.deepEqual([width(gif), height(gif), frame_count(gif)], [16, 16, 2]);
  assert.deepEqual(calls, [PUT_UPLOAD, CHECK_ALL, READ_ALL, PUT_IMAGE, DELETE_UPLOAD]);
  assert.deepEqual(published.get(KEY), GIF);
  assert.equal(uploaded.size, 0);
});

test("大きい GIF は、範囲に分けて最後まで確かめる", async () => {
  const { store, calls, published } = createStore();
  assert.equal(await findError(store(LARGE_GIF)), undefined);
  assert.deepEqual(published.get(KEY), LARGE_GIF);

  const ranges = calls.flatMap((call) => {
    const [, offset, length] = /^uploads\.get \S+ (\d+)\+(\d+)$/.exec(call) ?? [];
    return offset && length ? [{ offset: Number(offset), length: Number(length) }] : [];
  });
  assert.equal(ranges.length, 3);
  let checked = 0;
  for (const { offset, length } of ranges) {
    // 画像データのブロックが範囲の終わりをまたいだら、ブロックの後ろから続ける。前の範囲との間は、1 ブロックより短い
    assert(offset < checked + 255 && offset + length > checked);
    assert(length <= RANGE_BYTES);
    checked = offset + length;
  }
  assert.equal(checked, LARGE_GIF.length);
  assert.deepEqual(calls.slice(-3), [READ_ALL, PUT_IMAGE, DELETE_UPLOAD]);
});

test("最後の範囲が 1 バイトだけになる GIF も、最後まで確かめて公開用に写す", async () => {
  // 画像データの終わりの 0 が、最初の範囲の最後のバイトになるように、ブロックで埋める
  const bytes = new Uint8Array(RANGE_BYTES + 1);
  const start = [...HEAD, ...FRAME.slice(0, -4)];
  bytes.set(start);
  const end = RANGE_BYTES - 1;
  for (let at = start.length; at < end; at += 256) bytes[at] = Math.min(255, end - at - 1);
  bytes[RANGE_BYTES] = 0x3b;

  const { store, calls, published } = createStore();
  assert.equal(await findError(store(bytes)), undefined);
  assert.deepEqual(published.get(KEY), bytes);
  assert.deepEqual(calls, [
    PUT_UPLOAD,
    `uploads.get ${KEY} 0+${RANGE_BYTES}`,
    `uploads.get ${KEY} ${RANGE_BYTES}+1`,
    READ_ALL,
    PUT_IMAGE,
    DELETE_UPLOAD,
  ]);
});

test("形が違えば公開用に置かず、検査前の画像を消す", async () => {
  const changed = LARGE_GIF.slice();
  changed[changed.length - 1] = 0;
  const cases = [
    new TextEncoder().encode("<svg></svg>"),
    GIF.subarray(0, -1),
    Uint8Array.of(...GIF, 0),
    // コマがない
    Uint8Array.of(...HEAD, 0x3b),
    changed,
  ];
  for (const bytes of cases) {
    const { store, calls, uploaded, published } = createStore();
    assert(UploadError$isInvalidGif(await findError(store(bytes))));
    assert.equal(calls.at(-1), DELETE_UPLOAD);
    assert(!calls.includes(PUT_IMAGE));
    assert.equal(uploaded.size + published.size, 0);
  }
});

test("容量が範囲の外なら、R2 に置かない", async () => {
  for (const size of [0, 5_000_001]) {
    const { store, calls } = createStore();
    assert(UploadError$isInvalidSize(await findError(store(GIF, size))));
    assert.deepEqual(calls, []);
  }
});

test("届いた大きさが違えば、確かめずに消す", async () => {
  const { store, calls } = createStore();
  assert(UploadError$isSizeMismatch(await findError(store(GIF, GIF.length + 1))));
  assert.deepEqual(calls, [PUT_UPLOAD, DELETE_UPLOAD]);
});

test("同じキーに同じ画像があれば成功とし、違う画像があれば上書きしない", async () => {
  const same = createStore({ existing: GIF });
  assert.equal(await findError(same.store(GIF)), undefined);
  assert.deepEqual(same.calls.slice(-3), [PUT_IMAGE, HEAD_IMAGE, DELETE_UPLOAD]);

  const other = createStore({ existing: OTHER_GIF });
  assert(UploadError$isImageExists(await findError(other.store(GIF))));
  assert.deepEqual(other.published.get(KEY), OTHER_GIF);
  assert.equal(other.uploaded.size, 0);
});

test("途中で検査前の画像が替わるか消えたら、公開用に置かない", async () => {
  for (const before of [`uploads.get ${KEY} 0+`, READ_ALL]) {
    // 同じ中身でも、置き直されていれば別の画像として扱う
    for (const to of [OTHER_GIF, GIF, undefined]) {
      const { store, published } = createStore({ change: { before, to } });
      await assert.rejects(store(GIF));
      assert.equal(published.size, 0);
    }
  }
});

test("R2 の呼び出しが失敗したら例外を投げ、検査前の画像を残す", async () => {
  for (const fails of [CHECK_ALL, READ_ALL, PUT_IMAGE]) {
    const { store, uploaded, published } = createStore({ fails });
    await assert.rejects(store(GIF));
    assert.deepEqual(uploaded.get(KEY), GIF);
    assert.equal(published.size, 0);
  }
  await assert.rejects(createStore({ fails: PUT_UPLOAD }).store(GIF));
  await assert.rejects(createStore({ existing: GIF, fails: HEAD_IMAGE }).store(GIF));
});

test("範囲が途中で終わったら、確かめたことにしない", async () => {
  const { etag, size } = describe(GIF);
  const uploads = { get: async () => ({ version: "1", body: stream(GIF.subarray(0, 60)) }) };
  const progress = { offset: 0, width: 0, height: 0, frameCount: 0, isInImage: false };
  await assert.rejects(checkRange(uploads, { key: KEY, etag, version: "1", size }, progress), /途中で終わった/);
});

test("検査前の画像を消せなくても、結果は変えない", async () => {
  const { store, published } = createStore({ fails: DELETE_UPLOAD });
  assert.equal(await findError(store(GIF)), undefined);
  assert.deepEqual(published.get(KEY), GIF);
  const invalid = createStore({ fails: DELETE_UPLOAD });
  assert(UploadError$isInvalidGif(await findError(invalid.store(GIF.subarray(1)))));
});
