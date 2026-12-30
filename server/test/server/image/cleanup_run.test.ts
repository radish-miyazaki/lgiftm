// 1 時間ごとの片付けを、入口から呼んで確かめる。SQL は本物、bucket は中身を覚える偽物を使う。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";
import { BROKEN_DATABASE, createEnv, entrypoints } from "../api_env.ts";
import { backend, migrate } from "../backend.ts";

const NOW = 1_800_000_000;
const HOUR = 3600;
const LAST_RUN = "last-run.txt";

const toId = (name: string) => name.padEnd(26, "z");
const image = (name: string) => `i/${toId(name)}.gif`;
const upload = (name: string) => `upload/${toId(name)}.gif`;

const STEPS = ["compare", "finishDeleting", "abandon", "cleanUploads"] as const;
const GROUPS = ["finish"] as const;
type Name = (typeof STEPS)[number] | (typeof GROUPS)[number];
// 削除中の画像が 1 組ある回に、別の実行として呼ばれる順番
const ALL: Name[] = ["compare", "finishDeleting", "finish", "abandon", "cleanUploads"];

type Stored = { text: string; uploaded: number };

// fails は、消せないキー
function createBucket(keys: string[], fails: (key: string) => boolean) {
  // 1 つずつ消すと失敗し、まとめて消すと、残ったまま成功を返すキー
  const stuck = new Set<string>();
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
      if (typeof keys === "string" && stuck.has(keys)) throw new Error("このキーだけを消せない");
      for (const key of [keys].flat()) {
        if (fails(key)) throw new Error("R2 につながらない");
        if (!stuck.has(key)) objects.delete(key);
      }
    },
    async list({ prefix, limit }) {
      const found = [...objects].filter(([key]) => key.startsWith(prefix)).slice(0, limit);
      return { objects: found.map(([key, { uploaded }]) => ({ key, uploaded: new Date(uploaded * 1000) })) };
    },
    head: async () => assert.fail(),
  };
  return { bucket, objects, stuck, keys: () => [...objects.keys()].sort() };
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
  // 別の実行として呼ばれたものの名前
  const calls: Name[] = [];
  return {
    calls,
    exec,
    env,
    buckets: { images, stopped, uploads },
    // 予定の時刻だけを渡す。実際の時刻とは違う
    // replaced は、別の実行の代わりに動かす関数。undefined を返すと、本物を動かす
    async run(
      uploads = env.UPLOADS,
      replaced: Partial<Record<Name, (input: string) => Promise<string> | undefined>> = {},
    ) {
      calls.length = 0;
      const context = { exports: {} };
      const [steps, groups] = [entrypoints.CleanupSteps, entrypoints.CleanupGroups].map((entrypoint) =>
        Reflect.construct(entrypoint, [context, { ...env, UPLOADS: uploads }]),
      );
      const call =
        (target: Record<string, (input: string) => Promise<string>>, name: Name) =>
        (input: string): Promise<string> => {
          calls.push(name);
          return replaced[name]?.(input) ?? target[name]!(input);
        };
      const CleanupSteps = {
        compare: call(steps, "compare"),
        finishDeleting: call(steps, "finishDeleting"),
        abandon: call(steps, "abandon"),
        cleanUploads: call(steps, "cleanUploads"),
      };
      const CleanupGroups = { finish: call(groups, "finish") };
      Object.assign(context.exports, { CleanupGroups });
      const controller = { scheduledTime: now * 1000, cron: "0 * * * *", noRetry() {} };
      await entrypoints.default.scheduled(controller, env, { exports: { CleanupSteps } });
    },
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
  const { exec, run, calls, states, keys, lastRun, advance, logs } = await create(t);
  const before = [await states(), keys()];
  await run();
  assert.deepEqual(calls, ["compare"]);
  assert.deepEqual(await lastRun(), [NOW, String(NOW)]);
  assert.deepEqual(before, [await states(), keys().map((names) => names.filter((name) => name !== LAST_RUN))]);
  assert.deepEqual(logs(), { errors: [], infos: ["最初の日時を書いた: 片付けは、次の回から始める"] });

  advance(HOUR);
  await run();
  assert.deepEqual(calls, ALL);
  assert.deepEqual(await lastRun(), [NOW + HOUR, String(NOW + HOUR)]);
  // 途中で止まっていた a は、削除中にするだけで、次の回に消す。検査前の画像だけは、古いので、ここで消える
  assert.deepEqual(await states(), { a: "deleting", p: "published", s: "stopped" });
  assert.deepEqual(keys(), [[image("a"), image("p")], [image("a"), image("s"), LAST_RUN], []]);
  assert.deepEqual(logs(), { errors: [], infos: ["片付けた: 消し終えた 1、途中で止まっていた 1、検査前 2"] });

  advance(HOUR);
  await run();
  assert.deepEqual(await states(), { p: "published", s: "stopped" });
  assert.deepEqual({ ...(await exec("SELECT image_count, bytes FROM usage_total"))[0] }, { image_count: 2, bytes: 20 });
  assert.deepEqual(keys(), [[image("p")], [image("s"), LAST_RUN], []]);
  assert.deepEqual(logs(), { errors: [], infos: ["片付けた: 消し終えた 1、途中で止まっていた 0、検査前 0"] });
});

// 削除中の e と、途中で止まった b を足す。画像は 3 つの bucket の全部にある
async function addImages({ exec, buckets }: Awaited<ReturnType<typeof create>>) {
  for (const [name, state] of [
    ["e", "deleting"],
    ["b", "preparing"],
  ] as const) {
    await exec(
      `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
       VALUES ('${toId(name)}', 7, '${name}', 'lgtm', 10, '${state}', ${NOW - HOUR})`,
    );
    const { images, stopped, uploads } = buckets;
    for (const { objects } of [images, stopped]) objects.set(image(name), { text: "GIF", uploaded: NOW });
    // 検査前の古い画像の片付けでは消えないように、新しくする
    uploads.objects.set(upload(name), { text: "GIF", uploaded: NOW + HOUR });
  }
  await exec("UPDATE usage_total SET image_count = 6, bytes = 60");
}

test("片付ける画像が 2 枚以上あっても、全部を 3 つの bucket から消してから、行を消す", async (t) => {
  const cleanup = await create(t);
  const { exec, run, states, keys, advance, logs } = cleanup;
  await addImages(cleanup);
  await run();
  advance(HOUR);
  await run();
  assert.deepEqual(keys(), [
    [image("a"), image("b"), image("p")],
    [image("a"), image("b"), image("s"), LAST_RUN],
    [upload("b")],
  ]);
  assert.deepEqual(await states(), { a: "deleting", b: "deleting", p: "published", s: "stopped" });
  assert.deepEqual({ ...(await exec("SELECT image_count, bytes FROM usage_total"))[0] }, { image_count: 4, bytes: 40 });

  advance(HOUR);
  await run();
  assert.deepEqual(keys(), [[image("p")], [image("s"), LAST_RUN], []]);
  assert.deepEqual(await states(), { p: "published", s: "stopped" });
  assert.deepEqual({ ...(await exec("SELECT image_count, bytes FROM usage_total"))[0] }, { image_count: 2, bytes: 20 });
  assert.deepEqual(logs().errors, []);
});

test("bucket の中の 1 つのキーだけを消せないとき、その画像の行を残し、ほかの画像は片付ける", async (t) => {
  for (const [name, label] of [
    ["images", "公開用"],
    ["stopped", "停止用"],
    ["uploads", "検査前"],
  ] as const) {
    const cleanup = await create(t);
    const { run, states, buckets, advance, logs } = cleanup;
    await addImages(cleanup);
    await run();
    advance(HOUR);
    const key = name === "uploads" ? upload("e") : image("e");
    buckets[name].stuck.add(key);
    logs();
    await assert.rejects(run(), /片付けが終わらなかった/);
    assert.deepEqual(await states(), { e: "deleting", a: "deleting", b: "deleting", p: "published", s: "stopped" });
    assert.ok(buckets[name].objects.has(key));
    assert.deepEqual(logs().errors, [`片付けられない: ${toId("e")}: ${label}: Error: このキーだけを消せない`]);
    t.mock.restoreAll();
  }
});

test("同じ予定の時刻でもう一度呼ばれても、D1 が戻されたとは見なさず、片付けを続ける", async (t) => {
  const { run, states, keys, lastRun, advance, logs } = await create(t);
  await run();
  for (const [time, rest, restKeys] of [
    // 途中で止まっていた画像は、削除中にしてから 1 時間たつまで残す
    [
      NOW,
      { a: "deleting", p: "published", s: "stopped" },
      [[image("a"), image("p")], [image("a"), image("s"), LAST_RUN], []],
    ],
    [NOW + HOUR, { p: "published", s: "stopped" }, [[image("p")], [image("s"), LAST_RUN], []]],
  ] as const) {
    for (let i = 0; i < 2; i++) {
      await run();
      assert.deepEqual(await lastRun(), [time, String(time)]);
      assert.deepEqual(await states(), rest);
      assert.deepEqual(keys(), restKeys);
    }
    advance(HOUR);
  }
  assert.deepEqual(logs().errors, []);
});

test("D1 が過去に戻されたら、公開中の画像の行が準備中に戻っていても、何も消さずに発行を止める", async (t) => {
  const { exec, run, calls, states, keys, lastRun, advance, logs } = await create(t);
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
    assert.deepEqual(calls, ["compare"]);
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
  assert.deepEqual(keys(), [[image("a"), image("d"), image("p")], [image("a"), image("s"), LAST_RUN], []]);
  assert.deepEqual(logs(), {
    errors: [`片付けられない: ${toId("d")}: 公開用: Error: R2 につながらない`],
    infos: ["片付けた: 消し終えた 0、途中で止まっていた 1、検査前 2"],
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
  const { run, buckets, states, advance } = await create(t);
  const { images, stopped } = buckets;
  await run(images.bucket);
  advance(HOUR);
  for (const { bucket } of [images, stopped]) await run(bucket);
  assert.deepEqual(await states(), { a: "deleting", p: "published", s: "stopped" });
  assert.deepEqual(
    [images.keys(), stopped.keys()],
    [
      [image("a"), image("p")],
      [image("a"), image("s"), LAST_RUN],
    ],
  );
});

const stop = () => Promise.reject(new Error("実行が止まった"));

test("前回の日時を比べる実行が途中で止まったら、何も消さない。ほかの実行が止まったときは、残りを続ける", async (t) => {
  const { run, calls, states, keys, advance, logs } = await create(t);
  await run();
  advance(HOUR);
  const before = [await states(), keys()];
  logs();
  for (const [answer, reason] of [
    [stop, "Error: 実行が止まった"],
    [async () => "{}", "自分を呼んだ結果の形が違う"],
  ] as const) {
    await assert.rejects(run(undefined, { compare: answer }), /片付けが終わらなかった/);
    assert.deepEqual(calls, ["compare"]);
    assert.deepEqual(logs(), { errors: [`片付けを止めた: ${reason}`], infos: [] });
  }
  assert.deepEqual([await states(), keys()], before);

  // 削除中だった d は残り、途中で止まった a は削除中になり、古い検査前の画像は消える
  await assert.rejects(run(undefined, { finishDeleting: stop }), /片付けが終わらなかった/);
  assert.deepEqual(calls, ["compare", "finishDeleting", "abandon", "cleanUploads"]);
  assert.deepEqual(await states(), { d: "deleting", a: "deleting", p: "published", s: "stopped" });
  assert.deepEqual(keys(), [[image("a"), image("d"), image("p")], [image("a"), image("d"), image("s"), LAST_RUN], []]);
  assert.deepEqual(logs(), {
    errors: ["片付けられない: 削除中の画像を片付けたか分からない: Error: 実行が止まった"],
    infos: ["片付けた: 消し終えた 0、途中で止まっていた 1、検査前 3"],
  });

  advance(HOUR);
  await assert.rejects(run(undefined, { abandon: stop, cleanUploads: stop }), /片付けが終わらなかった/);
  assert.deepEqual(await states(), { p: "published", s: "stopped" });
  assert.deepEqual(logs(), {
    errors: [
      "片付けられない: 途中で止まった画像を削除中にしたか分からない: Error: 実行が止まった",
      "片付けられない: 検査前の画像を片付けたか分からない: Error: 実行が止まった",
    ],
    infos: ["片付けた: 消し終えた 2、途中で止まっていた 0、検査前 0"],
  });
});

test("1 つの組の実行が途中で止まっても、ほかの組は片付け、止まった組は次の回にやり直す", async (t) => {
  const { exec, run, calls, states, advance, logs } = await create(t);
  // d と合わせて 7 枚。1 つ目の組は、d、f、g になる
  for (const [index, name] of ["f", "g", "h", "i", "j", "k"].entries()) {
    await exec(
      `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
       VALUES ('${toId(name)}', 7, '${name}', 'lgtm', 10, 'deleting', ${NOW - HOUR + index + 1})`,
    );
  }
  await exec("UPDATE usage_total SET image_count = 10, bytes = 100");
  await run();
  advance(HOUR);
  logs();
  const failed = ["d", "f", "g"].map(toId);
  const finish = (input: string) => (input.includes(failed[0]!) ? stop() : undefined);
  await assert.rejects(run(undefined, { finish }), /片付けが終わらなかった/);
  assert.equal(calls.filter((name) => name === "finish").length, 3);
  assert.deepEqual(Object.keys(await states()).sort(), ["a", "d", "f", "g", "p", "s"]);
  assert.deepEqual(logs(), {
    errors: [`片付けられない: ${failed.join("、")}: 片付けたか分からない: Error: 実行が止まった`],
    // 止まった組の d と、途中で止まった a の、検査前の画像は、古いので、ここで消える
    infos: ["片付けた: 消し終えた 4、途中で止まっていた 1、検査前 3"],
  });
  await run();
  assert.deepEqual(Object.keys(await states()).sort(), ["a", "p", "s"]);
  assert.deepEqual({ ...(await exec("SELECT image_count, bytes FROM usage_total"))[0] }, { image_count: 3, bytes: 30 });
});

test("渡された値の形が違えば、D1 と bucket に触らずに断る", async () => {
  const context = { exports: {} };
  const checked = '{"now":1,"last_run":1}';
  for (const [entrypoint, names, inputs] of [
    [entrypoints.CleanupSteps, STEPS, ["", "null", "{}", '"1"', '{"now":1}']],
    [entrypoints.CleanupGroups, GROUPS, ["", "{}", checked, `{"checked":${checked},"ids":["../a"]}`, '{"ids":[]}']],
  ] as const) {
    const target = Reflect.construct(entrypoint, [context, createEnv(BROKEN_DATABASE)]);
    for (const name of names) {
      for (const input of inputs) {
        const answer = await target[name](input);
        assert.equal(answer, '{"failed":"自分を呼んだ値の形が違う"}', `${name} ${input}`);
      }
    }
  }
});

test("前の回より早い予定の時刻で呼ばれても、その時刻で 1 時間たったかを比べる", async (t) => {
  const { run, calls, states, keys, advance } = await create(t);
  await run();
  const before = [await states(), keys()];
  advance(-1);
  await run();
  assert.deepEqual(calls, STEPS);
  assert.deepEqual([await states(), keys()], before);
});

test("日時を比べた後で D1 が過去に戻されたら、準備中の画像を片付けない", async (t) => {
  const { exec, run, states, advance } = await create(t);
  await run();
  advance(HOUR);
  const rewind = async () => {
    await exec(`UPDATE health SET last_run_at = ${NOW + HOUR - 1}`);
    return '{"done":{"count":0,"failures":[]}}';
  };
  await run(undefined, { finishDeleting: rewind });
  assert.deepEqual(await states(), { d: "deleting", a: "preparing", p: "published", s: "stopped" });
});

test("前の回より早い時刻で呼ばれ、日時を比べた後で D1 が過去に戻されても、準備中の画像を片付けない", async (t) => {
  const { exec, run, states, advance } = await create(t);
  await run();
  advance(HOUR);
  await run();
  await exec(
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
     VALUES ('${toId("n")}', 7, 'n', 'lgtm', 10, 'preparing', ${NOW - HOUR})`,
  );
  // 予定の時刻は、前の回の 1 秒前。D1 も、その時刻に戻す
  advance(-1);
  const rewind = async () => {
    await exec(`UPDATE health SET last_run_at = ${NOW + HOUR - 1}`);
    return '{"done":{"count":0,"failures":[]}}';
  };
  await run(undefined, { finishDeleting: rewind });
  assert.equal((await states())["n"], "preparing");
});
