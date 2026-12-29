// 1 時間ごとの片付けを、入口から呼んで確かめる。SQL は本物、bucket は中身を覚える偽物を使う。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { run } from "../../../build/dev/javascript/server/server/image/cleanup.mjs";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";
import { createEnv, entrypoints } from "../api_env.ts";
import { backend, migrate } from "../backend.ts";

const NOW = 1_800_000_000;
const HOUR = 3600;
const LAST_RUN = "last-run.txt";

const toId = (name: string) => name.padEnd(26, "z");
const image = (name: string) => `i/${toId(name)}.gif`;
const upload = (name: string) => `upload/${toId(name)}.gif`;

type Stored = { text: string; uploaded: number };

// fails は、消せないキー
function createBucket(keys: string[], fails: (key: string) => boolean) {
  const objects = new Map<string, Stored>(keys.map((key) => [key, { text: "GIF", uploaded: NOW - HOUR }]));
  const bucket: Bucket = {
    async get(key) {
      const stored = objects.get(key);
      return stored ? { version: "1", body: new Blob([stored.text]).stream() } : null;
    },
    async put(key, value) {
      const text = await new Response(value).text();
      objects.set(key, { text, uploaded: NOW });
      return { etag: "", version: "1", size: text.length };
    },
    async delete(keys) {
      for (const key of [keys].flat()) {
        if (fails(key)) throw new Error("R2 につながらない");
        objects.delete(key);
      }
    },
    async list({ prefix, limit }) {
      const found = [...objects].filter(([key]) => key.startsWith(prefix)).slice(0, limit);
      return { objects: found.map(([key, { uploaded }]) => ({ key, uploaded: new Date(uploaded * 1000) })) };
    },
    head: async () => assert.fail(),
  };
  return { bucket, objects, keys: () => [...objects.keys()].sort() };
}

// 削除中、途中で止まった画像、公開中、停止中の行が 1 つずつあり、どれも 1 時間以上たっている。
// 削除中と途中の画像は、3 つの bucket の全部に残っている
// fails は、消せない画像の、bucket の名前とキー
async function create(t: TestContext, fails: (bucket: string, key: string) => boolean = () => false) {
  const [error, info] = (["error", "info"] as const).map((name) => t.mock.method(console, name, () => {}).mock);
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results;
  await exec("INSERT INTO accounts (id, is_allowed) VALUES (7, 1)");
  await exec("INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 20, 1000)");
  for (const [name, state] of [
    ["d", "deleting"],
    ["a", "preparing"],
    ["p", "published"],
    ["s", "stopped"],
  ]) {
    await exec(
      `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
       VALUES ('${toId(name!)}', 7, '${name}', 'lgtm', 10, '${state}', ${NOW - HOUR},
         ${state === "published" || state === "stopped" ? NOW - HOUR : "NULL"})`,
    );
  }
  await exec("UPDATE usage_total SET image_count = 4, bytes = 40");
  const images = createBucket(["d", "a", "p"].map(image), (key) => fails("IMAGES", key));
  const stopped = createBucket(["d", "a", "s"].map(image), (key) => fails("STOPPED", key));
  const uploads = createBucket(["d", "a", "none"].map(upload), (key) => fails("UPLOADS", key));
  const env = {
    ...createEnv(database),
    IMAGES: images.bucket,
    STOPPED: stopped.bucket,
    UPLOADS: uploads.bucket,
  };
  let now = NOW;
  return {
    database,
    exec,
    env,
    buckets: { images, stopped, uploads },
    // 予定の時刻だけを渡す。実際の時刻とは違う
    run: () => entrypoints.default.scheduled({ scheduledTime: now * 1000, cron: "0 * * * *", noRetry() {} }, env),
    states: async () =>
      Object.fromEntries(
        (await exec("SELECT id, state FROM images")).map((row) => [String(row["id"])[0], row["state"]]),
      ),
    keys: () => [images.keys(), stopped.keys(), uploads.keys()],
    lastRun: async () => [
      (await exec("SELECT last_run_at FROM health"))[0]?.["last_run_at"],
      stopped.objects.get(LAST_RUN)?.text,
    ],
    advance(seconds: number) {
      now += seconds;
    },
    // 呼ぶまでに書いたログ
    logs() {
      const lines = [error!, info!].map(({ calls }) => calls.map((call) => call.arguments.join(": ")));
      for (const mock of [error!, info!]) mock.resetCalls();
      return { errors: lines[0], infos: lines[1] };
    },
  };
}

test("最初の回は日時を書くだけにし、次の回に、消すべき画像だけを 3 つの bucket から消す", async (t) => {
  const { exec, run, states, keys, lastRun, advance, logs } = await create(t);
  const before = [await states(), keys()];
  await run();
  assert.deepEqual(await lastRun(), [NOW, String(NOW)]);
  assert.deepEqual(before, [await states(), keys().map((names) => names.filter((name) => name !== LAST_RUN))]);
  assert.deepEqual(logs(), { errors: [], infos: ["最初の日時を書いた: 片付けは、次の回から始める"] });

  advance(HOUR);
  await run();
  assert.deepEqual(await lastRun(), [NOW + HOUR, String(NOW + HOUR)]);
  // 途中で止まっていた画像の行は、もう一度消してから片付けるので、まだ残す
  assert.deepEqual(await states(), { a: "deleting", p: "published", s: "stopped" });
  assert.deepEqual(keys(), [[image("p")], [image("s"), LAST_RUN], []]);
  assert.deepEqual(logs(), { errors: [], infos: ["片付けた: 消し終えた 1、途中で止まっていた 1、検査前 1"] });

  advance(HOUR);
  await run();
  assert.deepEqual(await states(), { p: "published", s: "stopped" });
  assert.deepEqual({ ...(await exec("SELECT image_count, bytes FROM usage_total"))[0] }, { image_count: 2, bytes: 20 });
  assert.deepEqual(keys(), [[image("p")], [image("s"), LAST_RUN], []]);
  assert.deepEqual(logs(), { errors: [], infos: ["片付けた: 消し終えた 1、途中で止まっていた 0、検査前 0"] });
});

test("同じ予定の時刻でもう一度呼ばれても、D1 が戻されたとは見なさず、片付けを続ける", async (t) => {
  const { run, states, keys, lastRun, advance, logs } = await create(t);
  await run();
  for (const [time, rest] of [
    // 途中で止まっていた画像の行は、削除中にしてから 1 時間たつまで残す
    [NOW, { a: "deleting", p: "published", s: "stopped" }],
    [NOW + HOUR, { p: "published", s: "stopped" }],
  ] as const) {
    for (let i = 0; i < 2; i++) {
      await run();
      assert.deepEqual(await lastRun(), [time, String(time)]);
      assert.deepEqual(await states(), rest);
      assert.deepEqual(keys(), [[image("p")], [image("s"), LAST_RUN], []]);
    }
    advance(HOUR);
  }
  assert.deepEqual(logs().errors, []);
});

test("D1 が過去に戻されたら、公開中の画像の行が準備中に戻っていても、何も消さずに発行を止める", async (t) => {
  const { exec, run, states, keys, lastRun, advance, logs } = await create(t);
  await run();
  advance(HOUR);
  // 前の回より前に戻す。そのとき p は、まだ準備中だった
  await exec(`UPDATE health SET last_run_at = ${NOW - 1}`);
  await exec("UPDATE images SET state = 'preparing', published_at = NULL WHERE request_key = 'p'");
  const before = [await states(), keys()];
  logs();
  // 運営者が日時をそろえるまで、毎回止まる
  for (let i = 0; i < 2; i++) {
    await assert.rejects(run(), /片付けが終わらなかった/);
    assert.deepEqual([await states(), keys()], before);
    assert.deepEqual(await lastRun(), [NOW - 1, String(NOW)]);
    assert.equal((await exec("SELECT is_stopped FROM settings"))[0]?.["is_stopped"], 1);
    assert.deepEqual(logs(), { errors: ["片付けを止めた: D1 が過去に戻されたので、発行を止めた"], infos: [] });
    advance(HOUR);
  }
});

test("1 つを消せなくても残りを続け、消せなかった理由をログに書いて、失敗で終える", async (t) => {
  let isBroken = true;
  const { run, states, keys, advance, logs } = await create(
    t,
    (bucket, key) => isBroken && bucket === "IMAGES" && key === image("d"),
  );
  await run();
  advance(HOUR);
  logs();
  await assert.rejects(run(), /片付けが終わらなかった/);
  // 行を消すと画像を見つけられなくなるので、d の行は残す
  assert.deepEqual(await states(), { d: "deleting", a: "deleting", p: "published", s: "stopped" });
  assert.deepEqual(keys(), [[image("d"), image("p")], [image("s"), LAST_RUN], []]);
  assert.deepEqual(logs(), {
    errors: [`片付けられない: ${toId("d")}: 公開用: Error: R2 につながらない`],
    infos: ["片付けた: 消し終えた 0、途中で止まっていた 1、検査前 1"],
  });

  isBroken = false;
  advance(HOUR);
  await run();
  assert.deepEqual(await states(), { p: "published", s: "stopped" });
  assert.deepEqual(keys(), [[image("p")], [image("s"), LAST_RUN], []]);
});

test("行のない検査前の画像だけを消せないときも、失敗で終え、ほかの失敗と合わせてログに書く", async (t) => {
  const uploadError = "片付けられない: 古い検査前の画像を消せない: Error: R2 につながらない";
  const deleteError = `片付けられない: ${toId("d")}: 停止用: Error: R2 につながらない`;
  for (const [hasOther, errors] of [
    [false, [uploadError]],
    [true, [deleteError, uploadError]],
  ] as const) {
    const { run, advance, logs } = await create(
      t,
      (bucket, key) => key === upload("none") || (hasOther && bucket === "STOPPED" && key === image("d")),
    );
    await run();
    advance(HOUR);
    logs();
    await assert.rejects(run(), /片付けが終わらなかった/);
    assert.deepEqual(logs().errors, errors);
    t.mock.restoreAll();
  }
});

test("検査前の bucket と公開用の bucket を取り違えても、公開中と停止中の画像を消さない", async (t) => {
  const { database, buckets, states, advance } = await create(t);
  const { images, stopped } = buckets;
  const clean = (uploads: Bucket, now: number) => run(database, images.bucket, stopped.bucket, uploads, now);
  await clean(images.bucket, NOW);
  advance(HOUR);
  for (const { bucket } of [images, stopped]) assert.equal(await clean(bucket, NOW + HOUR), true);
  assert.deepEqual(await states(), { a: "deleting", p: "published", s: "stopped" });
  assert.deepEqual([images.keys(), stopped.keys()], [[image("p")], [image("s"), LAST_RUN]]);
});
