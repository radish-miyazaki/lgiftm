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
  // 本文の途中で起きる失敗
  error?: Error;
  waitUntil?: (promise: Promise<unknown>) => void;
};

async function createDatabase() {
  const database = await backend.connect();
  await migrate(database);
  return database;
}

async function create(context: TestContext) {
  const database = await createDatabase();
  const exec = async (sql: string) =>
    (await database.batch([database.prepare(sql)]))[0]!.results.map((row) => ({ ...Object(row) }));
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
      error,
      waitUntil,
    }: Options = {}) {
      let isRead = false;
      const body = new ReadableStream(
        {
          pull(controller) {
            isRead = true;
            if (error) return controller.error(error);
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
  const { UploadSteps, UploadRanges } = entrypoints;
  const steps = [
    t.mock.method(UploadSteps.prototype, "check", UploadSteps.prototype.check),
    t.mock.method(UploadRanges.prototype, "check", UploadRanges.prototype.check),
    t.mock.method(UploadSteps.prototype, "copy", UploadSteps.prototype.copy),
  ];
  const first = await publish();
  // 確かめる処理と写す処理は、自分を呼んで、別の実行で動かす
  assert.deepEqual(
    steps.map(({ mock }) => mock.callCount()),
    [1, 1, 1],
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
  // 始める実行と、終える実行も、呼んだ側が先に終わっても続ける
  assert.equal(kept.length, 3);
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
  assert.deepEqual(log(), [["発行できない", "本文を置く: Error: R2 につながらない"]]);
  assert.equal(images.size, 0);

  env.UPLOADS = uploads;
  assert.equal((await publish()).status, 200);
});

test("写した後で公開中にできなければ、検査前の画像を残し、許可が戻ってから送り直すと公開する", async (t) => {
  const environment = await create(t);
  const { publish, exec, uploads, images } = environment;
  const { prototype } = entrypoints.UploadSteps;
  const { copy } = prototype;
  t.mock.method(prototype, "copy", async function (this: object, input: string) {
    const output = await Reflect.apply(copy, this, [input]);
    await exec("UPDATE accounts SET is_allowed = 0");
    return output;
  });
  const { status, body } = await publish();
  assert.deepEqual([status, body], [403, { error: "not-allowed" }]);
  assert.deepEqual([images.size, uploads.size], [1, 1]);
  assert.deepEqual(await exec("SELECT state, run FROM images"), [{ state: "preparing", run: null }]);
  t.mock.restoreAll();
  await exec("UPDATE accounts SET is_allowed = 1");
  await assertPublishedOnce(environment);
});

test("断る画像でも、確かめている間に別の実行に引き継がれていたら、検査前の画像を残す", async (t) => {
  const { publish, exec, uploads, images } = await create(t);
  t.mock.method(entrypoints.UploadSteps.prototype, "check", async () => {
    await exec("UPDATE images SET run = 'other'");
    return '{"done":null}';
  });
  const { status, body } = await publish();
  assert.deepEqual([status, body], [422, { error: "invalid-gif" }]);
  assert.deepEqual([images.size, uploads.size], [0, 1]);
  assert.deepEqual(await exec("SELECT state, run FROM images"), [{ state: "preparing", run: "other" }]);
});

test("公開中にした後で、検査前の画像を消せなくても、URL を返す", async (t) => {
  const { publish, env, exec, uploads, log } = await create(t);
  env.UPLOADS = { ...env.UPLOADS, delete: () => Promise.reject(new Error("R2 につながらない")) };
  assert.equal((await publish()).status, 200);
  assert.deepEqual(log(), [["検査前の画像を消せない", "Error: R2 につながらない"]]);
  assert.equal(uploads.size, 1);
  assert.deepEqual(await exec("SELECT state FROM images"), [{ state: "published" }]);
});

test("確かめる範囲が 2 つに分かれる GIF も、公開する", async (t) => {
  const { publish, exec, images } = await create(t);
  await exec("UPDATE settings SET total_bytes_limit = 2000000");
  const { prototype } = entrypoints.UploadRanges;
  const checkRange = t.mock.method(prototype, "check", prototype.check);
  assert.equal((await publish({ bytes: LARGE_GIF })).status, 200);
  assert.equal(checkRange.mock.callCount(), 2);
  assert.ok([...images.values()].every(({ bytes }) => Buffer.from(bytes).equals(LARGE_GIF)));
  assert.equal(images.size, 1);
});

type Call = (input: string, self?: object) => Promise<string>;

// 自分を呼ぶ入口の 1 つを、最初の 1 回だけ replace に替える。call は、もとの処理で、self を渡すと、ほかの binding で動く
function replaceFirst(
  context: TestContext,
  name: "start" | "finish",
  replace: (call: Call, input: string) => Promise<string>,
) {
  const prototype = Object(name === "start" ? entrypoints.PublishStart : entrypoints.PublishFinish).prototype;
  const original = prototype[name];
  let isFirst = true;
  context.mock.method(prototype, name, function (this: object, input: string) {
    const call: Call = (value, self = this) => Reflect.apply(original, self, [value]);
    if (!isFirst) return call(input);
    isFirst = false;
    return replace(call, input);
  });
}

const LOST = () => Promise.reject(new Error("応答がない"));
const FAILED = { status: 500, body: { error: "failed" } };

// もう一度送ると、二重に数えずに公開し、検査前の画像も、実行の番号も残さない
async function assertPublishedOnce({ publish, exec, uploads, images }: Awaited<ReturnType<typeof create>>) {
  const { status, body } = await publish();
  assert.equal(status, 200);
  assert.deepEqual([...images.keys()], [new URL(body.url).pathname.slice(1)]);
  assert.equal(uploads.size, 0);
  assert.deepEqual(await exec("SELECT state, run FROM images"), [{ state: "published", run: null }]);
  assert.deepEqual(await exec("SELECT image_count FROM usage_daily"), [{ image_count: 1 }]);
  assert.deepEqual(await exec("SELECT image_count, bytes FROM usage_total"), [{ image_count: 1, bytes: GIF.length }]);
}

test("本文の途中で接続が切れたら、実行を終え、同じ番号ですぐに送り直せる", async (t) => {
  const environment = await create(t);
  const { publish, exec, uploads, log } = environment;
  const { status, body } = await publish({ error: new Error("切れた") });
  assert.deepEqual({ status, body }, FAILED);
  assert.deepEqual(log(), [["発行できない", "本文を置く: Error: 切れた"]]);
  assert.equal(uploads.size, 0);
  assert.deepEqual(await exec("SELECT state, run, put_count FROM images"), [
    { state: "preparing", run: null, put_count: 2 },
  ]);
  await assertPublishedOnce(environment);
});

test("始めた応答だけが失われても、本文を読まずに実行を終え、同じ番号ですぐに送り直せる", async (t) => {
  // 前に失敗した番号で、画像の行がすでにあるときも同じ
  for (const hasRow of [false, true]) {
    const environment = await create(t);
    const { publish, exec, calls, log } = environment;
    if (hasRow) await publish({ error: new Error("切れた") });
    calls.length = 0;
    replaceFirst(t, "start", async (call, input) => {
      await call(input);
      const [row] = await exec("SELECT run FROM images");
      assert.ok(row.run);
      return LOST();
    });
    assert.deepEqual(await publish(), { ...FAILED, isRead: false });
    assert.deepEqual(log().at(-1), ["発行できない", "始める: Error: 応答がない"]);
    assert.deepEqual(calls, []);
    assert.deepEqual(await exec("SELECT state, run FROM images"), [{ state: "preparing", run: null }]);
    await assertPublishedOnce(environment);
    t.mock.restoreAll();
  }
});

test("始める前に失敗したら、枚数に数えない", async (t) => {
  const environment = await create(t);
  replaceFirst(t, "start", LOST);
  assert.deepEqual(await environment.publish(), { ...FAILED, isRead: false });
  assert.deepEqual(await environment.exec("SELECT image_count FROM usage_daily"), []);
  await assertPublishedOnce(environment);
});

test("呼ぶ側が諦めた後に、遅れて始まった実行は、3 分たつと引き継げる", async (t) => {
  const environment = await create(t);
  const { publish, exec } = environment;
  let startLate: () => Promise<string> = LOST;
  replaceFirst(t, "start", (call, input) => {
    startLate = () => call(input);
    return LOST();
  });
  assert.equal((await publish()).status, 500);
  await startLate();
  assert.deepEqual(await publish(), { status: 409, body: { error: "running" }, isRead: false });
  // 3 分たったことにする
  await exec("UPDATE images SET run_started_at = run_started_at - 180");
  await assertPublishedOnce(environment);
});

test("終える実行が例外になったら、公開せず、同じ番号ですぐに送り直せる", async (t) => {
  const environment = await create(t);
  const { publish, exec, images, log } = environment;
  replaceFirst(t, "finish", LOST);
  const { status, body } = await publish();
  assert.deepEqual({ status, body }, FAILED);
  assert.deepEqual(log(), [["発行できない", "終える: Error: 応答がない"]]);
  assert.equal(images.size, 0);
  assert.deepEqual(await exec("SELECT state, run FROM images"), [{ state: "preparing", run: null }]);
  await assertPublishedOnce(environment);
});

test("終える実行の応答が失われる間に、別の実行に引き継がれたら、引き継いだ実行を終えない", async (t) => {
  const { publish, exec } = await create(t);
  replaceFirst(t, "finish", async () => {
    await exec("UPDATE images SET run = 'other'");
    return LOST();
  });
  assert.equal((await publish()).status, 500);
  assert.deepEqual(await exec("SELECT state, run FROM images"), [{ state: "preparing", run: "other" }]);
});

test("公開が済んで応答だけが失われたら、公開したまま、送り直しに同じ画像の URL を返す", async (t) => {
  const environment = await create(t);
  const { publish, exec, images, calls } = environment;
  replaceFirst(t, "finish", async (call, input) => {
    await call(input);
    return LOST();
  });
  const { status, body } = await publish();
  assert.deepEqual({ status, body }, FAILED);
  assert.deepEqual(await exec("SELECT state, run FROM images"), [{ state: "published", run: null }]);
  const [key] = images.keys();
  calls.length = 0;
  await assertPublishedOnce(environment);
  assert.deepEqual([[...images.keys()], calls], [[key], []]);
});

test("自分を呼んだ結果の形が違えば、公開したことにせず、実行を終える", async (t) => {
  const shape = "自分を呼んだ結果の形が違う";
  for (const [output, reason] of [
    ["", shape],
    ["{}", shape],
    ['{"done":{}}', shape],
    ['{"done":{"refused":"other"}}', shape],
    ['{"done":{"accepted":{"prepared":"../a"}}}', shape],
    ['{"failed":"理由"}', "理由"],
  ] as const) {
    for (const name of ["start", "finish"] as const) {
      // 終えたときの値は、中身を読まない
      if (name === "finish" && output.includes("prepared")) continue;
      const environment = await create(t);
      const { publish, exec, images, log } = environment;
      replaceFirst(t, name, async (call, input) => {
        if (name === "start") await call(input);
        return output;
      });
      const { status, body } = await publish();
      assert.deepEqual({ status, body }, FAILED, `${name} ${output}`);
      const label = name === "start" ? "始める" : "終える";
      assert.deepEqual(log(), [["発行できない", `${label}: ${reason}`]], `${name} ${output}`);
      assert.equal(images.size, 0);
      assert.deepEqual(await exec("SELECT run FROM images"), [{ run: null }], `${name} ${output}`);
      await assertPublishedOnce(environment);
      t.mock.restoreAll();
    }
  }
});

test("渡された値の形が違えば、D1 も bucket も使わずに失敗を返す", async () => {
  const context = { waitUntil() {}, exports: { UploadSteps: {}, UploadRanges: {} } };
  const env = createEnv(BROKEN_DATABASE);
  const failed = JSON.stringify({ failed: "自分を呼んだ値の形が違う" });
  for (const input of ["", "{}", '{"request":{}}']) {
    assert.equal(await Reflect.construct(entrypoints.PublishStart, [context, env]).start(input), failed);
    assert.equal(await Reflect.construct(entrypoints.PublishFinish, [context, env]).finish(input), failed);
    assert.equal(await Reflect.construct(entrypoints.UploadSteps, [context, env]).check(input), failed);
  }
});

// D1 か bucket を使う stop 番目の処理の前で、進むのを待たせる
function pause(env: ReturnType<typeof createEnv>, stop: number) {
  const [reached, resumed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let count = 0;
  const wrap = <T extends object>(target: T, names: string[]): T =>
    new Proxy(target, {
      get(_, name) {
        const value: unknown = Reflect.get(target, name);
        if (typeof value !== "function" || !names.includes(String(name))) return value;
        return async (...input: unknown[]) => {
          if (++count === stop) {
            reached.resolve();
            await resumed.promise;
          }
          return Reflect.apply(value, target, input);
        };
      },
    });
  const names = ["put", "get", "head", "delete"];
  return {
    reached: reached.promise,
    resume: () => resumed.resolve(),
    env: {
      ...env,
      DATABASE: wrap(env.DATABASE, ["batch"]),
      UPLOADS: wrap(env.UPLOADS, names),
      IMAGES: wrap(env.IMAGES, names),
    },
  };
}

test("終える実行が、どこで止まってから遅れて動いても、同じ番号の画像を 1 枚だけ公開する", async (t) => {
  // 確かめる範囲を読む、続けてよいかを聞く、写すために読む、写す、公開中にする、検査前の画像を消す
  const steps = 6;
  // 遅れた実行が動き出す時期。送り直す前、送り直した本文を置いた後、送り直した分を公開した後
  for (const timing of ["before", "during", "after"] as const) {
    for (let stop = 1; stop <= steps; stop++) {
      const label = `${timing} ${stop}`;
      const isPublished = stop === steps;
      // もう公開中なので、送り直しても、本文を置かない
      if (isPublished && timing === "during") continue;
      const environment = await create(t);
      const { env, exec, publish, uploads, images } = environment;
      const paused = pause(env, stop);
      let late: Promise<string> | undefined;
      replaceFirst(t, "finish", async (call, input) => {
        const context = { waitUntil() {}, exports: {} };
        const UploadSteps = Reflect.construct(entrypoints.UploadSteps, [context, paused.env]);
        const UploadRanges = Reflect.construct(entrypoints.UploadRanges, [context, paused.env]);
        Object.assign(context.exports, { UploadSteps, UploadRanges });
        late = call(input, { ctx: context, env: paused.env });
        const isReached = await Promise.race([paused.reached.then(() => true), late.then(() => false)]);
        assert.ok(isReached, label);
        return LOST();
      });
      const first = await publish();
      assert.deepEqual([first.status, first.body], [500, { error: "failed" }], label);
      const resume = async () => {
        paused.resume();
        const answer = JSON.parse((await late)!);
        const isExpected = isPublished ? "accepted" in answer.done : "refused" in answer.done || timing === "after";
        assert.ok(isExpected, `${label} ${JSON.stringify(answer)}`);
      };
      const row = { state: isPublished ? "published" : "preparing", run: null };
      assert.deepEqual(await exec("SELECT state, run FROM images"), [row], label);
      if (timing === "before") {
        await resume();
        assert.deepEqual(await exec("SELECT state, run FROM images"), [row], label);
      }
      if (timing === "during") {
        const { UPLOADS: bucket } = env;
        env.UPLOADS = {
          ...bucket,
          async put(...input) {
            const stored = await bucket.put(...input);
            await resume();
            return stored;
          },
        };
      }
      const second = await publish();
      env.UPLOADS = environment.env.UPLOADS;
      if (timing === "after") await resume();
      assert.equal(second.status, 200, label);
      assert.deepEqual([images.size, uploads.size], [1, 0], label);
      await assertPublishedOnce(environment);
      t.mock.restoreAll();
    }
  }
});
