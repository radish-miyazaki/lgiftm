// 発行の要求を API の Worker に送り、D1 と bucket に何が残るかを確かめる。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { hash } from "../../../build/dev/javascript/server/server/platform/secret.ts";
import { BROKEN_DATABASE, createEnv, entrypoints, ORIGIN, send } from "../api_env.ts";
import { backend, migrate } from "../backend.ts";
import { createBucket, GIF, LARGE_GIF } from "./bucket.ts";

const KEY = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const SCREEN_HEADERS = { origin: ORIGIN, "content-type": "image/gif" };
const COOKIE = { cookie: "__Host-session=session-value" };

type Options = {
  query?: string;
  headers?: Record<string, string>;
  bytes?: Uint8Array;
  length?: string | null;
  waitUntil?: (promise: Promise<unknown>) => void;
};

async function createDatabase() {
  const database = await backend.connect();
  await migrate(database);
  return database;
}

async function create(context: TestContext) {
  const database = await createDatabase();
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results.map(Object);
  await exec("INSERT INTO accounts (id, is_allowed) VALUES (7, 1)");
  await exec(
    `INSERT INTO sessions (hash, account_id, expires_at) VALUES ('${await hash("session-value")}', 7, 4000000000)`,
  );
  await exec("INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 2, 1000)");
  const calls: string[] = [];
  const [uploads, images] = [createBucket("uploads", calls), createBucket("images", calls)];
  const env = { ...createEnv(database), UPLOADS: uploads.bucket, IMAGES: images.bucket };
  const { mock: log } = context.mock.method(console, "error", () => {});
  context.mock.method(console, "warn", () => {});
  return {
    env,
    exec,
    calls,
    uploads: uploads.objects,
    images: images.objects,
    log: () => log.calls.map((call) => call.arguments),
    async publish({
      query = `?key=${KEY}&phrase=ship-it`,
      headers = { ...SCREEN_HEADERS, ...COOKIE },
      bytes = GIF,
      length = String(bytes.length),
      waitUntil,
    }: Options = {}) {
      let isRead = false;
      const body = new ReadableStream(
        {
          pull(controller) {
            isRead = true;
            controller.enqueue(bytes);
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const init = {
        method: "POST",
        headers: { ...headers, ...(length !== null && { "content-length": length }) },
        body,
        // Node は、body にストリームを渡すときに求める
        duplex: "half",
      };
      const response = await send(new Request(`${ORIGIN}/api/images${query}`, init), env, waitUntil);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(response.headers.getSetCookie(), []);
      const text = await response.text();
      return { status: response.status, body: text && JSON.parse(text), isRead };
    },
  };
}

test("公開した GIF の URL を返し、送り直しても 1 枚と数える", async (t) => {
  const { publish, exec, uploads, images } = await create(t);
  const { checkRange, copy } = entrypoints.UploadSteps.prototype;
  const steps = [
    t.mock.method(entrypoints.UploadSteps.prototype, "checkRange", checkRange),
    t.mock.method(entrypoints.UploadSteps.prototype, "copy", copy),
  ];
  const first = await publish();
  // 確かめる処理と写す処理は、自分を呼んで、別の実行で動かす
  assert.deepEqual(
    steps.map(({ mock }) => mock.callCount()),
    [1, 1],
  );
  assert.equal(first.status, 200);
  assert.match(first.body.url, /^https:\/\/images\.screen\.example\/i\/[a-z0-9]{26}\.gif$/);
  const key = new URL(first.body.url).pathname.slice(1);
  assert.deepEqual([...images.keys()], [key]);
  assert.deepEqual(images.get(key)?.bytes, GIF);
  assert.equal(uploads.size, 0);
  const now = Date.now() / 1000;
  const [row] = await exec("SELECT account_id, phrase, state, published_at FROM images");
  const { published_at: publishedAt, ...rest } = row;
  assert.deepEqual(rest, { account_id: 7, phrase: "ship-it", state: "published" });
  // ミリ秒ではなく、秒で書く
  assert.ok(publishedAt <= now && publishedAt > now - 60);

  assert.deepEqual(await publish(), { ...first, isRead: false });
  assert.deepEqual(
    (await exec("SELECT image_count FROM usage_daily")).map((usage) => usage.image_count),
    [1],
  );
});

test("発行の途中で同じ番号を送ると、2 つ目は本文を読まずに断り、1 つ目を公開する", async (t) => {
  const { publish, env, images, log } = await create(t);
  const { UPLOADS: uploads } = env;
  const [reached, resumed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  env.UPLOADS = {
    ...uploads,
    async put(...input) {
      reached.resolve();
      await resumed.promise;
      return uploads.put(...input);
    },
  };
  const first = publish();
  // 置く前に断られたときに、待ち続けない
  await Promise.race([reached.promise, first]);
  assert.deepEqual(await publish(), { status: 409, body: { error: "running" }, isRead: false });
  resumed.resolve();
  assert.equal((await first).status, 200);
  assert.equal(images.size, 1);
  assert.deepEqual(log(), []);
});

test("応答を待たずに接続が切れても、発行を終えるまで続ける", async (t) => {
  const { publish, env, exec } = await create(t);
  const { UPLOADS: uploads } = env;
  const resumed = Promise.withResolvers<void>();
  env.UPLOADS = {
    ...uploads,
    async put(...input) {
      await resumed.promise;
      return uploads.put(...input);
    },
  };
  const kept: Promise<unknown>[] = [];
  const response = publish({ waitUntil: (promise) => kept.push(promise) });
  assert.equal(kept.length, 1);
  resumed.resolve();
  await kept[0];
  const [row] = await exec("SELECT state, run FROM images");
  assert.deepEqual([row.state, row.run], ["published", null]);
  await response;
});

test("画面からの要求で、ログインしていると分かるまで、本文を読まず、D1 と bucket に何も書かない", async (t) => {
  const { publish, env, exec, calls, log } = await create(t);
  for (const headers of [
    COOKIE,
    { ...COOKIE, ...SCREEN_HEADERS, origin: "https://other.example" },
    { ...COOKIE, ...SCREEN_HEADERS, origin: "https://images.screen.example" },
    { ...COOKIE, ...SCREEN_HEADERS, "content-type": "application/json" },
    { ...COOKIE, ...SCREEN_HEADERS, "content-type": "image/gif; a=b" },
  ]) {
    env.DATABASE = BROKEN_DATABASE;
    assert.deepEqual(await publish({ headers }), { status: 403, body: "", isRead: false });
  }
  assert.deepEqual(await publish(), { status: 500, body: { error: "failed" }, isRead: false });
  assert.deepEqual(log(), [["API が失敗した", "Error: D1 につながらない"]]);

  env.DATABASE = await createDatabase();
  for (const headers of [SCREEN_HEADERS, { ...SCREEN_HEADERS, cookie: "__Host-session=other" }]) {
    assert.deepEqual(await publish({ headers }), { status: 401, body: { error: "not-logged-in" }, isRead: false });
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await exec("SELECT id FROM images"), []);
});

test("長さ、番号、文言の形が違えば、本文を読まず、枚数にも数えない", async (t) => {
  const { publish, exec, calls } = await create(t);
  const invalid = { status: 400, body: { error: "invalid-request" }, isRead: false };
  for (const length of [null, "", "0", "-1", "1.5", "1e3", "0x10", "10, 10", "a"]) {
    assert.deepEqual(await publish({ length }), invalid, String(length));
  }
  for (const query of ["", `?key=${KEY}`, "?phrase=lgtm", "?key=a&phrase=lgtm", `?key=${KEY}&phrase=LGTM`]) {
    assert.deepEqual(await publish({ query }), invalid, query);
  }
  assert.deepEqual(await publish({ length: "5000001" }), { status: 413, body: { error: "too-large" }, isRead: false });
  assert.deepEqual(calls, []);
  assert.deepEqual(await exec("SELECT image_count FROM usage_daily"), []);
});

test("申し込んだ長さと違う本文と、形の違う GIF は、公開しない", async (t) => {
  const { publish, images, log } = await create(t);
  const shorter = await publish({ length: String(GIF.length - 1) });
  assert.deepEqual([shorter.status, shorter.body], [500, { error: "failed" }]);
  assert.deepEqual(log(), [["発行できない", "届いた長さが、申し込んだ長さと違う"]]);

  const query = `?key=${KEY.replace("0", "1")}&phrase=lgtm`;
  const broken = await publish({ query, bytes: Uint8Array.of(...GIF.subarray(0, -1), 0) });
  assert.deepEqual([broken.status, broken.body], [422, { error: "invalid-gif" }]);
  assert.equal(images.size, 0);
});

test("上限と停止の理由を返す", async (t) => {
  const { publish, exec, log } = await create(t);
  const check = async (sql: string, status: number, error: string) => {
    await exec(sql);
    const result = await publish();
    assert.deepEqual(result, { status, body: { error }, isRead: false }, sql);
  };
  await check("UPDATE settings SET daily_image_limit = 0", 429, "daily-limit-reached");
  await check("UPDATE settings SET daily_image_limit = 1, total_bytes_limit = 1", 503, "total-limit-reached");
  await check("UPDATE settings SET is_stopped = 1", 503, "stopped");
  await check("UPDATE accounts SET is_allowed = 0", 403, "not-allowed");
  assert.deepEqual(log(), []);
  await check("DELETE FROM settings", 503, "stopped");
  assert.deepEqual(log(), [["発行できない", "上限の設定がない"]]);
});

test("R2 が失敗したら、理由をログだけに書き、同じ番号で送り直せる", async (t) => {
  const { publish, env, images, log } = await create(t);
  const { UPLOADS: uploads } = env;
  env.UPLOADS = { ...uploads, put: () => Promise.reject(new Error("R2 につながらない")) };
  const failed = await publish();
  assert.deepEqual([failed.status, failed.body], [500, { error: "failed" }]);
  assert.deepEqual(log(), [["発行できない", "Error: R2 につながらない"]]);
  assert.equal(images.size, 0);

  env.UPLOADS = uploads;
  assert.equal((await publish()).status, 200);
});

test("確かめる範囲が 2 つに分かれる GIF も、公開する", async (t) => {
  const { publish, exec, images } = await create(t);
  await exec("UPDATE settings SET total_bytes_limit = 1000000");
  const checkRange = t.mock.method(
    entrypoints.UploadSteps.prototype,
    "checkRange",
    entrypoints.UploadSteps.prototype.checkRange,
  );
  assert.equal((await publish({ bytes: LARGE_GIF })).status, 200);
  assert.equal(checkRange.mock.callCount(), 2);
  assert.ok([...images.values()].every(({ bytes }) => Buffer.from(bytes).equals(LARGE_GIF)));
  assert.equal(images.size, 1);
});
