// 画像を置く処理を、続けてよいかの答えを変えながら、中身を覚える偽の bucket で確かめる。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { type ImageId$, parse, to_string } from "../../../build/dev/javascript/core/core/image_id.mjs";
import {
  type Result,
  Result$Error,
  Result$Error$0,
  Result$isOk,
  Result$Ok,
  Result$Ok$0,
} from "../../../build/dev/javascript/server/gleam.mjs";
import { buckets, delete$, erase_all } from "../../../build/dev/javascript/server/server/image/delete.mjs";

import {
  type CompletionError$,
  CompletionError$CompletionFailed,
  CompletionError$Deleted,
  CompletionError$TakenOver,
} from "../../../build/dev/javascript/server/server/image/publication.mjs";
import { draft, publish } from "../../../build/dev/javascript/server/server/image/publish.mjs";
import { Request$Request } from "../../../build/dev/javascript/server/server/image/record.mjs";
import { check_range, copy, Steps$Steps, store } from "../../../build/dev/javascript/server/server/image/upload.mjs";
import { BatchError$BatchFailed } from "../../../build/dev/javascript/server/server/platform/d1.mjs";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";
import { backend, migrate } from "../backend.ts";

// 本物の bucket も渡せることを、型で確かめる
export const accept = (bucket: R2Bucket): Bucket => bucket;

const NOW = 1_800_000_000;
const ID = "abcdefghijklmnopqrstuvwxyz";
const KEY = `i/${ID}.gif`;
const UPLOAD_KEY = `upload/${ID}.gif`;
const REQUEST_KEY = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";

// 16×17 で 2 コマの GIF
const FRAME = [...[0x21, 0xf9, 4, 4, 5, 0, 0, 0], ...[0x2c, 0, 0, 0, 0, 16, 0, 16, 0, 0, 2, 2, 0x4c, 1, 0]];
const GIF = Uint8Array.of(
  ...new TextEncoder().encode("GIF89a"),
  ...[16, 0, 17, 0, 0, 0, 0],
  ...[0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0],
  ...FRAME,
  ...FRAME,
  0x3b,
);
const BROKEN = Uint8Array.of(...GIF.subarray(0, -1), 0);

type Stored = { bytes: Uint8Array; version: string; metadata: Record<string, string> | undefined };

const md5 = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("hex");

function createBucket(name: string, calls: string[]) {
  const objects = new Map<string, Stored>();
  let count = 0;
  const describe = ({ bytes, version }: Stored) => ({ etag: md5(bytes), version, size: bytes.length });
  const bucket: Bucket = {
    async put(key, value, { httpMetadata, customMetadata, onlyIf }) {
      calls.push(`${name}.put`);
      assert.equal(httpMetadata.contentType, "image/gif");
      const bytes = new Uint8Array(await new Response(value).arrayBuffer());
      if (onlyIf?.get("if-none-match") === "*" && objects.has(key)) return null;
      const stored = { bytes, version: `${name}-${++count}`, metadata: customMetadata };
      objects.set(key, stored);
      return describe(stored);
    },
    async get(key, options) {
      assert.ok(options);
      const { onlyIf, range = { offset: 0, length: Infinity } } = options;
      calls.push(`${name}.get`);
      const stored = objects.get(key);
      if (!stored) return null;
      if (md5(stored.bytes) !== onlyIf.etagMatches) return { version: stored.version };
      const bytes = stored.bytes.slice(range.offset, range.offset + range.length);
      return { version: stored.version, body: new Blob([bytes]).stream() };
    },
    async head(key) {
      calls.push(`${name}.head`);
      const stored = objects.get(key);
      return stored ? describe(stored) : null;
    },
    async delete(key) {
      calls.push(`${name}.delete`);
      assert.ok(typeof key === "string");
      objects.delete(key);
    },
    list: async () => assert.fail(),
  };
  return { bucket, objects };
}

type CheckRun = () => Promise<Result<undefined, CompletionError$>>;
type Step = (input: string) => Promise<string>;

// 型の名前と中身を、内側まで並べる
function show(value: unknown): string {
  if (typeof value !== "object" || value === null) return String(value);
  return [value.constructor.name, ...Object.values(value).map(show)].join(" ");
}

const id = Result$Ok$0(parse(ID))!;
const body = (bytes: Uint8Array) => new Blob([Uint8Array.from(bytes)]).stream();

function create() {
  const calls: string[] = [];
  const uploads = createBucket("uploads", calls);
  const images = createBucket("images", calls);
  const createStore = (
    bytes: Uint8Array,
    { checkRange, copyImage }: { checkRange?: Step; copyImage?: Step } = {},
    now = () => {
      calls.push("now");
      return NOW;
    },
  ) =>
    store(
      body(bytes),
      uploads.bucket,
      images.bucket,
      Steps$Steps(
        checkRange ?? ((input) => check_range(uploads.bucket, input)),
        copyImage ?? ((input) => copy(uploads.bucket, images.bucket, input)),
      ),
      now,
    );
  return {
    calls,
    uploads,
    images,
    createStore,
    // answers は、続けてよいかを聞かれるたびに、順に返す答え。undefined なら続けてよい
    async run(
      bytes: Uint8Array,
      {
        size = bytes.length,
        answers = [],
        ...steps
      }: { size?: number; answers?: (CompletionError$ | undefined)[]; checkRange?: Step; copyImage?: Step } = {},
    ) {
      const rest = [...answers];
      const checkRun: CheckRun = async () => {
        calls.push("check");
        const refused = rest.shift();
        return refused ? Result$Error(refused) : Result$Ok(undefined);
      };
      const result = await createStore(bytes, steps)(id, Request$Request(7, REQUEST_KEY, "ship-it", size), checkRun);
      return Result$isOk(result) ? "Ok" : show(Result$Error$0(result));
    },
  };
}

const REFUSALS: [CompletionError$, string][] = [
  [CompletionError$TakenOver(), "TakenOver"],
  [CompletionError$Deleted(), "Deleted"],
  [CompletionError$CompletionFailed(BatchError$BatchFailed("D1 の失敗")), "CompletionFailed BatchFailed D1 の失敗"],
];

function muteLog(context: TestContext) {
  const { error, warn } = {
    error: context.mock.method(console, "error", () => {}).mock,
    warn: context.mock.method(console, "warn", () => {}).mock,
  };
  return (level: "error" | "warn" = "error") => (level === "error" ? error : warn).calls.map((call) => call.arguments);
}

test("写す前と消す前に続けてよいかを聞き、公開用の画像に、行を作り直すための情報を付ける", async () => {
  const { run, calls, uploads, images } = create();
  assert.equal(await run(GIF), "Ok");
  assert.deepEqual(calls, [
    "uploads.put",
    "uploads.get",
    "check",
    "now",
    "uploads.get",
    "images.put",
    "check",
    "uploads.delete",
  ]);
  assert.equal(uploads.objects.size, 0);
  assert.deepEqual([...images.objects.keys()], [KEY]);
  const { bytes, metadata } = images.objects.get(KEY)!;
  assert.deepEqual(bytes, GIF);
  assert.deepEqual(metadata, { account_id: "7", phrase: "ship-it", copied_at: String(NOW) });
});

test("写す前に断られたら、写さず、検査前の画像も消さない", async (t) => {
  muteLog(t);
  for (const [refusal, name] of REFUSALS) {
    const { run, calls, uploads, images } = create();
    assert.equal(await run(GIF, { answers: [refusal] }), `Interrupted ${name}`);
    assert.deepEqual(calls, ["uploads.put", "uploads.get", "check"]);
    assert.deepEqual(uploads.objects.get(UPLOAD_KEY)?.bytes, GIF);
    assert.equal(images.objects.size, 0);
  }
});

test("消す前に断られたら、検査前の画像を残し、置いた結果をそのまま返す", async (t) => {
  const readErrors = muteLog(t);
  const other = GIF.slice();
  other[GIF.indexOf(0xf9) + 3] = 6;
  for (const [refusal] of REFUSALS) {
    const copied = create();
    assert.equal(await copied.run(GIF, { answers: [undefined, refusal] }), "Ok");
    assert.deepEqual(copied.images.objects.get(KEY)?.bytes, GIF);
    assert.deepEqual(copied.uploads.objects.get(UPLOAD_KEY)?.bytes, GIF);

    const invalid = create();
    assert.equal(await invalid.run(BROKEN, { answers: [refusal] }), "InvalidGif");
    assert.deepEqual(invalid.uploads.objects.get(UPLOAD_KEY)?.bytes, BROKEN);

    const mismatched = create();
    assert.equal(await mismatched.run(GIF, { size: GIF.length + 1, answers: [refusal] }), "SizeMismatch");
    assert.deepEqual(mismatched.uploads.objects.get(UPLOAD_KEY)?.bytes, GIF);

    const existing = create();
    existing.images.objects.set(KEY, { bytes: other, version: "old", metadata: undefined });
    assert.equal(await existing.run(GIF, { answers: [undefined, refusal] }), "ImageExists");
    assert.deepEqual(existing.uploads.objects.get(UPLOAD_KEY)?.bytes, GIF);
    assert.deepEqual(existing.images.objects.get(KEY)?.bytes, other);
  }
  // D1 の失敗だけは、ほかに知る方法がないので、ログに書く
  assert.deepEqual(readErrors(), Array(4).fill(["検査前の画像を消してよいか分からない", "D1 の失敗"]));
});

test("自分の呼び出しが失敗するか、返る値の形が違えば、写し終えたことにせず、検査前の画像を残す", async () => {
  const shape = "自分を呼んだ結果の形が違う";
  const failures: [Step, string][] = [
    [async () => Promise.reject(new TypeError("失敗")), "TypeError: 失敗"],
    [
      () => {
        throw new TypeError("失敗");
      },
      "TypeError: 失敗",
    ],
    [async () => '{"failed":"R2 の失敗"}', "R2 の失敗"],
    [async () => "", shape],
    [async () => "{}", shape],
    [async () => '{"done":1}', shape],
  ];
  for (const [step, reason] of failures) {
    for (const name of ["checkRange", "copyImage"]) {
      const { run, uploads, images } = create();
      assert.equal(await run(GIF, { [name]: step }), `StoreFailed ${reason}`);
      assert.deepEqual(uploads.objects.get(UPLOAD_KEY)?.bytes, GIF);
      assert.equal(images.objects.size, 0);
    }
  }
});

test("自分を呼ぶ入口は、渡された値の形が違えば、R2 を使わずに失敗を返す", async () => {
  const { calls, uploads, images } = create();
  const failed = JSON.stringify({ failed: "自分を呼んだ値の形が違う" });
  for (const input of ["", "{}", '{"upload":{}}']) {
    assert.equal(await check_range(uploads.bucket, input), failed);
    assert.equal(await copy(uploads.bucket, images.bucket, input), failed);
  }
  assert.deepEqual(calls, []);
});

test("届いた長さが、申し込んだ長さより長くても短くても断る", async () => {
  for (const size of [GIF.length - 1, GIF.length + 1]) {
    const { run, calls } = create();
    assert.equal(await run(GIF, { size }), "SizeMismatch");
    assert.deepEqual(calls, ["uploads.put", "check", "uploads.delete"]);
  }
});

test("GIF の形が違えば、違う所をログに書く。範囲の途中でも、全部を読んだ後でも同じ", async (t) => {
  const readLogs = muteLog(t);
  const { run } = create();
  assert.equal(await run(BROKEN), "InvalidGif");
  const noFrames = Uint8Array.of(...GIF.subarray(0, GIF.indexOf(0xf9) - 1), 0x3b);
  assert.equal(await run(noFrames), "InvalidGif");
  assert.deepEqual(readLogs("warn"), [
    ["GIF の形が違う", `位置 ${BROKEN.length - 1} のバイトが、書き出す形と違う`],
    ["GIF の形が違う", "コマがない"],
  ]);
});

test("検査前の bucket に置かれなければ、続けない", async () => {
  const { run, calls, uploads } = create();
  uploads.bucket.put = async () => null;
  assert.equal(await run(GIF), "StoreFailed Error: 条件を付けていないのに、置かれなかった");
  assert.deepEqual(calls, []);
});

test("公開用に置けなかった理由になる画像が、なくなっているか、大きさが違えば、写し終えたことにしない", async () => {
  const heads: Bucket["head"][] = [
    async () => null,
    async () => ({ etag: md5(GIF), version: "old", size: GIF.length + 1 }),
  ];
  for (const head of heads) {
    const { run, images } = create();
    images.objects.set(KEY, { bytes: GIF, version: "old", metadata: undefined });
    images.bucket.head = head;
    assert.equal(await run(GIF), "ImageExists");
  }
});

test("検査前の画像を消せなければ、理由をログに書き、置いた結果を返す", async (t) => {
  const readErrors = muteLog(t);
  const { run, uploads } = create();
  uploads.bucket.delete = async () => Promise.reject(new Error("失敗"));
  assert.equal(await run(GIF), "Ok");
  assert.deepEqual(readErrors(), [["検査前の画像を消せない", "Error: 失敗"]]);
});

async function createDatabase() {
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results;
  await exec("INSERT INTO accounts (id, is_allowed) VALUES (7, 1)");
  await exec("INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 2, 1000)");
  return { database, exec, image: async () => ({ ...(await exec("SELECT * FROM images"))[0] }) };
}

test("発行すると公開用だけに残り、削除すると、どの bucket からもなくなる", async () => {
  const { database, image } = await createDatabase();
  const { calls, uploads, images, createStore } = create();
  const request = Result$Ok$0(draft(7, REQUEST_KEY, "ship-it", GIF.length))!;
  let time = NOW;
  const now = () => time++;
  const result = await publish(database, request, createStore(GIF, {}, now), now);
  assert.ok(Result$isOk(result));
  const imageId: ImageId$ = Result$Ok$0(result)!;
  const row = await image();
  assert.deepEqual([row["state"], row["width"], row["height"], row["frame_count"]], ["published", 16, 17, 2]);
  // R2 に置く前に足した回数と、実際に置いた回数が同じ
  assert.equal(row["put_count"], calls.filter((call) => call.endsWith(".put")).length);
  const key = `i/${to_string(imageId)}.gif`;
  assert.deepEqual([...images.objects.keys()], [key]);
  assert.equal(images.objects.get(key)?.metadata?.["account_id"], String(row["account_id"]));
  assert.equal(images.objects.get(key)?.metadata?.["phrase"], row["phrase"]);
  assert.equal(uploads.objects.size, 0);

  const stopped = createBucket("stopped", calls);
  stopped.objects.set(key, images.objects.get(key)!);
  uploads.objects.set(`upload/${to_string(imageId)}.gif`, images.objects.get(key)!);
  const all = buckets(images.bucket, stopped.bucket, uploads.bucket);
  // 2 回目は、もうない画像を消す
  for (let count = 0; count < 2; count++) {
    assert.ok(Result$isOk(await delete$(database, 7, to_string(imageId), all, now())));
    assert.equal(images.objects.size + stopped.objects.size + uploads.objects.size, 0);
  }
});

test("写している間に別の実行に引き継がれたら、公開中にせず、検査前の画像を残す", async () => {
  const { database, exec, image } = await createDatabase();
  const { uploads, images, createStore } = create();
  const request = Result$Ok$0(draft(7, REQUEST_KEY, "ship-it", GIF.length))!;
  const takeOver: Step = async (input) => {
    const output = await copy(uploads.bucket, images.bucket, input);
    await exec("UPDATE images SET run = 'other'");
    return output;
  };
  const result = await publish(database, request, createStore(GIF, { copyImage: takeOver }), () => NOW);
  assert.equal(show(Result$Error$0(result)), "NotCompleted TakenOver");
  const row = await image();
  assert.deepEqual([row["state"], row["run"]], ["preparing", "other"]);
  assert.equal(uploads.objects.size, 1);
});

test("R2 から消せなければ、理由を返す", async () => {
  const { uploads } = create();
  const bucket: Bucket = { ...uploads.bucket, delete: async () => Promise.reject(new Error("失敗")) };
  const result = await erase_all(id, buckets(bucket, bucket, bucket));
  const reasons = Result$Error$0(result);
  assert.ok(!Result$isOk(result) && reasons);
  assert.deepEqual(
    [...reasons],
    ["公開用", "停止用", "検査前"].map((name) => `${name}: Error: 失敗`),
  );
});
