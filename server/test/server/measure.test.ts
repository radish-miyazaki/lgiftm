import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { measure } from "../../build/dev/javascript/server/server/measure.ts";
import { checkPart, copy, type Parts, spin } from "../../build/dev/javascript/server/server/measure_trials.ts";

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

// 画像データの部分を増やして、1 つの範囲には収まらない長さにする
const start = GIF.byteLength - 5;
const block = Uint8Array.from({ length: 256 }, (_, index) => (index === 0 ? 255 : index));
const LARGE = Buffer.concat([GIF.subarray(0, start), ...Array(5000).fill(block), GIF.subarray(start)]);

type GetOptions = { onlyIf?: Headers | { etagMatches: string }; range?: { offset: number; length: number } };

function createBucket(fails = false) {
  const stored = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const record = (call: string) => {
    calls.push(call);
    if (fails) throw new Error("secret detail");
  };
  const find = (key: string) => {
    const bytes = stored.get(key);
    if (!bytes) return null;
    const etag = createHash("md5").update(bytes).digest("hex");
    return { etag, httpEtag: `"${etag}"`, size: bytes.byteLength };
  };
  return {
    calls,
    stored,
    async get(key: string, options?: GetOptions) {
      const { onlyIf, range } = options ?? {};
      record(`get ${key}${range ? ` ${range.offset}+${range.length}` : ""}`);
      const image = find(key);
      if (!image) return null;
      if (onlyIf && !(onlyIf instanceof Headers) && onlyIf.etagMatches !== image.etag) return image;
      const bytes = Uint8Array.from(stored.get(key)!);
      const body = new Blob([range ? bytes.subarray(range.offset, range.offset + range.length) : bytes]).stream();
      return { ...image, body };
    },
    async head(key: string) {
      record(`head ${key}`);
      return find(key);
    },
    async put(key: string, value: Uint8Array | ReadableStream, options: { httpMetadata: { contentType: string } }) {
      record(`put ${key} ${options.httpMetadata.contentType}`);
      stored.set(key, value instanceof Uint8Array ? value : Buffer.from(await new Response(value).arrayBuffer()));
      return find(key);
    },
    async delete(key: string) {
      record(`delete ${key}`);
      stored.delete(key);
    },
  };
}

// 自分を呼ぶ入口の代わり。呼ばれたことを bucket と同じ所に記録する
const createParts = (bucket: ReturnType<typeof createBucket>): Parts => ({
  async checkPart(input) {
    bucket.calls.push("checkPart");
    return checkPart(bucket, structuredClone(input));
  },
  async copy(from, to, etag) {
    bucket.calls.push("copy");
    return copy(bucket, from, to, etag);
  },
  async spin() {
    bucket.calls.push("spin");
    return spin();
  },
});

function send(
  bucket: ReturnType<typeof createBucket> | undefined,
  method: string,
  path = PATH,
  init: RequestInit = {},
) {
  const headers = { "x-measure-key": KEY };
  const request = new Request(`https://example.com/api/measure${path}`, { method, headers, ...init });
  const parts = createParts(bucket ?? createBucket());
  return measure(request, new URL(request.url).pathname.replace("/api/measure", ""), bucket, parts, SHA256);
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
const TRIALS = ["store-512k", "check-256k", "copy", "spin-apart", "spin-together"];
const COPIED = NAME.replace("1.gif", "6.gif");

test("保存してから、512KB ずつ続きを確かめる", async () => {
  const bucket = createBucket();
  assert.equal((await send(bucket, "POST", tryPath("store-512k"), { body: LARGE })).status, 204);
  assert.ok(LARGE.equals(bucket.stored.get(NAME)!));
  const [first, ...rest] = bucket.calls;
  assert.equal(first, PUT);
  const offsets = rest.filter((call) => call !== "checkPart").map((call) => call.split(" ")[2]!.split("+").map(Number));
  assert.equal(rest.length, offsets.length * 2);
  assert.equal(offsets.length, 3);
  assert.deepEqual(offsets[0], [0, 512 * 1024]);
  // 次の範囲は、前の範囲の終わりの近くのブロックから始まる
  for (const [i, [offset]] of offsets.entries()) {
    if (i > 0) assert.ok(Math.abs(offset! - offsets[i - 1]![0]! - 512 * 1024) < 1024);
  }
  assert.equal(offsets.at(-1)![0]! + offsets.at(-1)![1]!, LARGE.byteLength);
});

test("保存してある画像を、256KB ずつ確かめる", async () => {
  const bucket = createBucket();
  bucket.stored.set(NAME, LARGE);
  assert.equal((await send(bucket, "POST", tryPath("check-256k"))).status, 204);
  assert.equal(bucket.calls.filter((call) => call === "checkPart").length, 5);
  assert.equal(bucket.calls[0], `head ${NAME}`);
  assert.ok(!bucket.calls.some((call) => call.startsWith("put")));
});

// 範囲の長さを決めて最後まで確かめ、コマの数を返す。断られたら undefined を返す
async function checkAll(bytes: Uint8Array, length: number): Promise<number | undefined> {
  const bucket = createBucket();
  bucket.stored.set(NAME, bytes);
  const { etag, size } = (await bucket.head(NAME))!;
  let progress = { offset: 0, frames: 0, isInImage: false };
  while (progress.offset < size) {
    const next = await checkPart(bucket, { key: NAME, image: { etag, size }, progress, length });
    if (!next) return undefined;
    assert.ok(next.offset > progress.offset);
    progress = next;
  }
  return progress.frames;
}

// 画面とコマの両方に 256 色のカラーテーブルがある、4 コマの GIF
const TABLE = new Uint8Array(768).fill(1);
const HEAD = Buffer.concat([
  GIF.subarray(0, 10),
  Uint8Array.of(0xf7),
  GIF.subarray(11, 13),
  TABLE,
  GIF.subarray(13, 32),
]);
const COLORED = Buffer.concat([
  ...[GIF.subarray(32, 49), Uint8Array.of(0x87), TABLE, Uint8Array.of(8)],
  ...[...Array(9).fill(block), GIF.subarray(start, start + 4)],
]);
const VALID = Buffer.concat([HEAD, ...Array(4).fill(COLORED), GIF.subarray(-1)]);

test("範囲の境目がどこにあっても、同じ結果になる", async () => {
  const last = Buffer.from(VALID);
  last[last.byteLength - 2] = 1;
  // 2 つ目のコマの画像データを空にする
  const second = HEAD.byteLength + COLORED.byteLength;
  const frame = COLORED.subarray(0, 18 + 768 + 1);
  const empty = Buffer.concat([VALID.subarray(0, second), frame, Uint8Array.of(0), VALID.subarray(second)]);
  const invalid = [
    ...[VALID.subarray(0, -1), VALID.subarray(0, -150), Buffer.concat([VALID, GIF.subarray(-1)])],
    ...[last, empty],
  ];
  // 1 つ目の範囲の終わりを、2 つ目のコマの先頭と、ファイルの終わりの近くにも合わせる
  const starts = [1600, second, VALID.byteLength - 800];
  for (const length of starts.flatMap((first) => Array.from({ length: 800 }, (_, i) => first + i))) {
    assert.equal(await checkAll(VALID, length), 4, String(length));
    for (const broken of invalid) {
      assert.equal(await checkAll(broken, length), undefined, String(length));
    }
  }
});

test("GIF の形を決める所が 1 バイトでも違えば、断る", async () => {
  const frame = HEAD.byteLength;
  const image = frame + 18 + 768 + 1;
  const places = [
    ...Array.from({ length: 6 }, (_, i) => i),
    ...Array.from({ length: 19 }, (_, i) => frame - 19 + i),
    ...[0, 1, 2, 7, 8].map((i) => frame + i),
    // 画像データの最初、2 つ目、最後のサブブロックの長さと、終わりの 0
    ...[image, image + 256, image + 256 * 9, image + 256 * 9 + 3],
    VALID.byteLength - 1,
  ];
  for (const place of places) {
    const broken = Buffer.from(VALID);
    broken[place] = broken[place]! ^ 0x40;
    assert.equal(await checkAll(broken, 5000), undefined, String(place));
  }
  const empty = Buffer.concat([VALID.subarray(0, image), Uint8Array.of(0), GIF.subarray(-1)]);
  for (const broken of [empty, Buffer.concat([HEAD, GIF.subarray(-1)])]) {
    assert.equal(await checkAll(broken, 5000), undefined);
  }
});

test("後ろの範囲が GIF の形でないものと、画像がないときは断る", async () => {
  const broken = Buffer.from(LARGE);
  broken[start + 256 * 4000] = 7;
  const bucket = createBucket();
  for (const body of ["", "text", broken, LARGE.subarray(0, -1)]) {
    assert.equal((await send(bucket, "POST", tryPath("store-512k"), { body })).status, 400);
  }
  assert.equal((await send(bucket, "POST", tryPath("store-512k"))).status, 400);
  bucket.stored.set(NAME, new Uint8Array());
  assert.equal((await send(bucket, "POST", tryPath("check-256k"))).status, 400);
  bucket.stored.clear();
  for (const name of ["check-256k", "copy"]) assert.equal((await send(bucket, "POST", tryPath(name))).status, 400);
});

test("確かめている間に画像が替わったら、断る", async () => {
  const bucket = createBucket();
  bucket.stored.set(NAME, LARGE);
  const { etag, size } = (await bucket.head(NAME))!;
  bucket.stored.set(NAME, Buffer.concat([LARGE, GIF]));
  const progress = { offset: 0, frames: 0, isInImage: false };
  assert.equal(await checkPart(bucket, { key: NAME, image: { etag, size }, progress, length: 1000 }), undefined);
  assert.equal(await copy(bucket, NAME, COPIED, etag), false);
  assert.ok(!bucket.stored.has(COPIED));
});

test("範囲が途中で終わったら、確かめずに失敗する", async () => {
  const bucket = createBucket();
  bucket.stored.set(NAME, GIF);
  const { etag, size } = (await bucket.head(NAME))!;
  const progress = { offset: 0, frames: 0, isInImage: false };
  const input = { key: NAME, image: { etag, size: size + 1 }, progress, length: size + 1 };
  await assert.rejects(checkPart(bucket, input), /途中で終わった/);
});

test("写し先は、測定用の別の名前になる", async () => {
  const bucket = createBucket();
  for (let last = 0; last < 10; last++) {
    const [from, to] = [last, (last + 5) % 10].map((digit) => NAME.replace("1.gif", `${digit}.gif`));
    bucket.stored.set(from!, GIF);
    assert.equal((await send(bucket, "POST", `/try/copy/${from}`)).status, 204);
    assert.deepEqual(bucket.calls.splice(0), [`head ${from}`, "copy", `get ${from}`, `put ${to} image/gif`]);
    assert.ok(GIF.equals(bucket.stored.get(to!)!));
  }
});

test("計算だけの種類は、自分を呼ぶかどうかだけが違う", async () => {
  const bucket = createBucket();
  assert.equal((await send(bucket, "POST", tryPath("spin-apart"))).status, 204);
  assert.deepEqual(bucket.calls.splice(0), Array(30).fill("spin"));
  assert.equal((await send(bucket, "POST", tryPath("spin-together"))).status, 204);
  assert.deepEqual(bucket.calls, []);
});

test("合言葉がないか違えば、どの種類も自分を呼ばない", async () => {
  const bucket = createBucket();
  bucket.stored.set(NAME, GIF);
  for (const headers of [{}, { "x-measure-key": "" }, { "x-measure-key": "wrong" }, { "x-measure-key": SHA256 }]) {
    for (const name of TRIALS) {
      assert.equal((await send(bucket, "POST", tryPath(name), { body: GIF, headers })).status, 404, name);
    }
  }
  assert.deepEqual(bucket.calls, []);
});

test("知らない種類、測定用でない ID には 404 を返し、自分を呼ばない", async () => {
  const bucket = createBucket();
  const other = "/i/abcdefghijklmnopqrstuvwx01.gif";
  for (const path of [tryPath("unknown"), "/try/copy", PATH, ...TRIALS.map((name) => `/try/${name}${other}`)]) {
    assert.equal((await send(bucket, "POST", path, { body: GIF })).status, 404, path);
  }
  assert.deepEqual(bucket.calls, []);
});

test("R2 の失敗は、呼ばれた側で起きても 503 にする", async () => {
  for (const name of ["store-512k", "check-256k", "copy"]) {
    assert.equal((await send(createBucket(true), "POST", tryPath(name), { body: GIF })).status, 503, name);
  }
  const bucket = createBucket();
  bucket.stored.set(NAME, GIF);
  const get = async () => Promise.reject(new Error("secret detail"));
  assert.equal((await send({ ...bucket, get }, "POST", tryPath("check-256k"))).status, 503);
});

test("bucket の失敗は 503 にし、理由を応答に出さない", async () => {
  for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
    const response = await send(createBucket(true), method, PATH, method === "PUT" ? { body: GIF } : {});
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "");
    assert.doesNotMatch(JSON.stringify([...response.headers]), /secret/);
  }
});
