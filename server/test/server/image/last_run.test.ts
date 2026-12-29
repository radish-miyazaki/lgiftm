// 前回の日時の比べ方を、本物の SQL と、1 つのファイルだけを持つ偽の bucket で確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { Result$Error$0, Result$isOk, Result$Ok$0 } from "../../../build/dev/javascript/server/gleam.mjs";
import {
  Comparison$isNotRewound,
  Comparison$NotRewound$checked,
  check,
  describe,
  last_run,
  now,
} from "../../../build/dev/javascript/server/server/image/last_run.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";
import { backend, migrate } from "../backend.ts";

const NOW = 1_800_000_000;
const HOUR = 3600;
const DAY = 86_400;
const KEY = "last-run.txt";

// d1 が undefined なら、migration が入れた値のままにする
async function create({ r2 = String(NOW - HOUR), ...rest }: { d1?: number | undefined; r2?: string | null } = {}) {
  const { d1 } = { d1: NOW - HOUR, ...rest };
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results;
  await exec("INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 2, 1000)");
  if (d1 !== undefined) await exec(`UPDATE health SET last_run_at = ${d1}`);
  const file = { text: r2 };
  const calls: string[] = [];
  const records: Bucket = {
    async get(key, options) {
      assert.deepEqual([key, options], [KEY, undefined]);
      calls.push("R2 を読む");
      return file.text === null ? null : { version: "1", body: new Blob([file.text]).stream() };
    },
    async put(key, text, options) {
      assert.deepEqual([key, options], [KEY, { httpMetadata: { contentType: "text/plain; charset=utf-8" } }]);
      calls.push("R2 に書く");
      file.text = await new Response(text).text();
      return { etag: "", version: "2", size: file.text.length };
    },
    head: async () => assert.fail(),
    delete: async () => assert.fail(),
    list: async () => assert.fail(),
  };
  const connection: Database = {
    prepare: (sql) => database.prepare(sql),
    async batch(statements) {
      calls.push("D1");
      return database.batch(statements);
    },
  };
  return {
    database,
    connection,
    records,
    calls,
    file,
    exec,
    // D1 の日時、R2 の日時、発行が止まっているか
    async state() {
      const [row] = await exec("SELECT health.last_run_at, settings.is_stopped FROM health, settings");
      return [row?.["last_run_at"], file.text, row?.["is_stopped"]];
    },
    // 片付けてよければ日時、最初の日時を書いたら first、だめなら理由
    async run({
      at = NOW,
      database: other = connection,
      bucket = {},
    }: { at?: number; database?: Database; bucket?: Partial<Bucket> } = {}) {
      const result = await check(other, { ...records, ...bucket }, at);
      if (!Result$isOk(result)) return describe(Result$Error$0(result)!);
      const comparison = Result$Ok$0(result)!;
      return Comparison$isNotRewound(comparison) ? now(Comparison$NotRewound$checked(comparison)) : "first";
    },
  };
}

const REWOUND = "D1 が過去に戻されたので、発行を止めた";
const NO_RECORD = "R2 に、前回の日時がない";
const INVALID = "R2 に置かれた、前回の日時の形が違う";
const fail = async () => Promise.reject(new Error("失敗"));

test("前回と同じか、D1 のほうが新しければ、D1、R2 の順に今の日時を書いて続ける", async () => {
  // D1 のほうが新しくなるのは、前回、R2 に書けなかったとき
  for (const d1 of [NOW - HOUR, NOW - HOUR + 1]) {
    const { run, state, calls } = await create({ d1 });
    assert.equal(await run(), NOW);
    assert.deepEqual(await state(), [NOW, String(NOW), 0]);
    assert.deepEqual(calls, ["R2 を読む", "D1", "R2 に書く"]);
  }
});

test("D1 の日時が今より先なら、D1 の日時を R2 に書き、確かめた日時として渡す", async () => {
  const { connection, records, file } = await create({ d1: NOW + 1 });
  const result = await check(connection, records, NOW);
  const comparison = Result$isOk(result) && Result$Ok$0(result);
  assert.ok(comparison && Comparison$isNotRewound(comparison));
  const checked = Comparison$NotRewound$checked(comparison);
  assert.deepEqual([now(checked), last_run(checked), file.text], [NOW, NOW + 1, String(NOW + 1)]);
});

test("D1 のほうが古ければ、日時をそろえるまで、発行を止めたままにし、日時を書かない", async () => {
  // 0 は、日時を書く前まで戻されたとき
  for (const d1 of [NOW - HOUR - 1, 0]) {
    const { run, state, calls, exec } = await create({ d1 });
    const stopped = [d1, String(NOW - HOUR), 1];
    assert.equal(await run(), REWOUND);
    assert.deepEqual(await state(), stopped);
    // 先に発行だけを再開しても、次の回でまた止める
    await exec("UPDATE settings SET is_stopped = 0");
    assert.equal(await run({ at: NOW + HOUR }), REWOUND);
    assert.deepEqual(await state(), stopped);
    assert.deepEqual(calls, ["R2 を読む", "D1", "R2 を読む", "D1"]);

    await exec(`UPDATE health SET last_run_at = ${NOW - HOUR}`);
    assert.equal(await run({ at: NOW + 2 * HOUR }), NOW + 2 * HOUR);
    // 発行を再開するのは、運営者だけ
    assert.deepEqual(await state(), [NOW + 2 * HOUR, String(NOW + 2 * HOUR), 1]);
  }
});

test("health の行がなければ、過去に戻されたとみなす", async () => {
  const { run, exec } = await create();
  await exec("DELETE FROM health");
  assert.equal(await run(), REWOUND);
  assert.equal((await exec("SELECT is_stopped FROM settings"))[0]?.["is_stopped"], 1);
});

test("R2 の日時を読めなければ、D1 に触らずに終える", async () => {
  for (const r2 of ["", "0", "-1", "1.5", "2027-01-15", `${NOW} ${NOW}`]) {
    // 0 は、migration の直後
    for (const d1 of [NOW - HOUR, 0]) {
      const { run, state, calls } = await create({ d1, r2 });
      assert.equal(await run(), INVALID, r2);
      assert.deepEqual(calls, ["R2 を読む"]);
      assert.deepEqual(await state(), [d1, r2, 0]);
    }
  }
  const { run, calls } = await create();
  assert.equal(await run({ bucket: { get: fail } }), "R2 から、前回の日時を読めない: Error: 失敗");
  assert.deepEqual(calls, []);
});

test("migration の直後で、R2 にも日時がなければ、最初の日時を書き、次の回から続ける", async () => {
  const { run, state, calls } = await create({ d1: undefined, r2: null });
  assert.equal(await run(), "first");
  assert.deepEqual(calls, ["R2 を読む", "D1", "R2 に書く"]);
  assert.deepEqual(await state(), [NOW, String(NOW), 0]);
  assert.equal(await run({ at: NOW + HOUR }), NOW + HOUR);
  assert.deepEqual(await state(), [NOW + HOUR, String(NOW + HOUR), 0]);
});

test("R2 の日時だけがなければ、2 つをそろえるまで、日時を書かずに終える", async () => {
  for (const d1 of [1, NOW - HOUR]) {
    const { run, state, calls, file } = await create({ d1, r2: null });
    assert.equal(await run(), NO_RECORD);
    assert.equal(await run({ at: NOW + HOUR }), NO_RECORD);
    assert.deepEqual(calls, ["R2 を読む", "D1", "R2 を読む", "D1"]);
    assert.deepEqual(await state(), [d1, null, 0]);
    file.text = String(d1);
    assert.equal(await run({ at: NOW + 2 * HOUR }), NOW + 2 * HOUR);
  }
});

test("health の行も R2 の日時もなければ、最初の日時を書かずに終える", async () => {
  const { run, exec, file } = await create({ r2: null });
  await exec("DELETE FROM health");
  assert.equal(await run(), NO_RECORD);
  assert.equal(file.text, null);
});

test("最初の日時を D1 に書けなければ、R2 にも書かず、次の回に書き直す", async () => {
  const { run, state, database } = await create({ d1: undefined, r2: null });
  const prepare: Database["prepare"] = (sql) => database.prepare(sql);
  assert.equal(await run({ database: { prepare, batch: fail } }), "D1 の日時と比べられない: Error: 失敗");
  assert.deepEqual(await state(), [0, null, 0]);
  assert.equal(await run(), "first");
});

test("最初の日時を D1 にだけ書けたときは、次の回から、2 つをそろえるまで続けない", async () => {
  const cases = [
    ["R2 の失敗", "R2 に、今回の日時を書けない: Error: 失敗"],
    // D1 では確定したのに、応答だけが届かない
    ["D1 の応答の失敗", "D1 の日時と比べられない: Error: 失敗"],
  ];
  for (const [failure, reason] of cases) {
    const { run, state, file, connection } = await create({ d1: undefined, r2: null });
    const batch: Database["batch"] = async (statements) => {
      const results = await connection.batch(statements);
      return failure === "R2 の失敗" ? results : fail();
    };
    const bucket = failure === "R2 の失敗" ? { put: fail } : {};
    assert.equal(await run({ bucket, database: { prepare: (sql) => connection.prepare(sql), batch } }), reason);
    assert.deepEqual(await state(), [NOW, null, 0]);
    assert.equal(await run({ at: NOW + HOUR }), NO_RECORD);
    assert.deepEqual(await state(), [NOW, null, 0]);
    file.text = String(NOW);
    assert.equal(await run({ at: NOW + 2 * HOUR }), NOW + 2 * HOUR);
  }
});

test("最初の 2 つの回が重なっても、最初の日時を書くのは 1 回だけ", async () => {
  const { run, state, records } = await create({ d1: undefined, r2: null });
  // 片方が R2 を読んだ直後に、もう片方が最後まで進む
  const get: Bucket["get"] = async (key, options) => {
    const object = await records.get(key, options);
    assert.equal(await run({ at: NOW + 1 }), "first");
    return object;
  };
  assert.equal(await run({ bucket: { get } }), NO_RECORD);
  assert.deepEqual(await state(), [NOW + 1, String(NOW + 1), 0]);
  assert.equal(await run({ at: NOW + HOUR }), NOW + HOUR);
});

test("R2 の日時が 1 日を超えて先なら、発行を止めず、日時も書かずに終える", async () => {
  const near = await create({ d1: NOW + DAY, r2: String(NOW + DAY) });
  assert.equal(await near.run(), NOW);

  // ミリ秒で書くと、遠い未来になる
  for (const time of [NOW + DAY + 1, NOW * 1000]) {
    for (const d1 of [NOW - HOUR, time]) {
      const { run, state, calls } = await create({ d1, r2: String(time) });
      assert.equal(await run(), INVALID);
      assert.deepEqual(calls, ["R2 を読む"]);
      assert.deepEqual(await state(), [d1, String(time), 0]);
    }
  }
});

test("D1 の日時だけが遠い未来なら、次の回から、直すまで続けない", async () => {
  const { run } = await create({ d1: NOW * 1000 });
  assert.equal(await run(), NOW);
  assert.equal(await run({ at: NOW + HOUR }), INVALID);
  assert.equal(await run({ at: NOW + 2 * HOUR }), INVALID);
});

test("migration の直後に、R2 にだけ日時があれば、過去に戻されたとみなす", async () => {
  const { run, state } = await create({ d1: undefined });
  assert.equal(await run(), REWOUND);
  assert.deepEqual(await state(), [0, String(NOW - HOUR), 1]);
});

test("R2 の中身を読む途中で失敗したら、D1 に触らずに終える", async () => {
  const { run, calls } = await create();
  const body = new ReadableStream({ pull: (controller) => controller.error(new Error("途中の失敗")) });
  const reason = await run({ bucket: { get: async () => ({ version: "1", body }) } });
  assert.equal(reason, "R2 から、前回の日時を読めない: Error: 途中の失敗");
  assert.deepEqual(calls, []);
});

test("手で置いた日時の、末尾の改行を許す", async () => {
  const { run, state } = await create({ r2: `${NOW - HOUR}\n` });
  assert.equal(await run(), NOW);
  assert.deepEqual(await state(), [NOW, String(NOW), 0]);
});

test("D1 が失敗したら、R2 に書かない。実は書けていても、次の回は続けられる", async () => {
  const { run, state, database } = await create();
  const reason = "D1 の日時と比べられない: Error: 失敗";
  const prepare: Database["prepare"] = (sql) => database.prepare(sql);
  assert.equal(await run({ database: { prepare, batch: fail } }), reason);
  assert.deepEqual(await state(), [NOW - HOUR, String(NOW - HOUR), 0]);

  const batch: Database["batch"] = async (statements) => {
    await database.batch(statements);
    return fail();
  };
  assert.equal(await run({ database: { prepare, batch } }), reason);
  assert.deepEqual(await state(), [NOW, String(NOW - HOUR), 0]);
  assert.equal(await run({ at: NOW + HOUR }), NOW + HOUR);
});

test("R2 に書けなければ片付けず、次の回は続けられる", async () => {
  const { run, state } = await create();
  assert.equal(await run({ bucket: { put: fail } }), "R2 に、今回の日時を書けない: Error: 失敗");
  assert.deepEqual(await state(), [NOW, String(NOW - HOUR), 0]);
  assert.equal(await run({ at: NOW + HOUR }), NOW + HOUR);
});

test("2 つの回が重なり、日時の古いほうが後に終わっても、過去に戻されたように見えない", async () => {
  const { run, state, records } = await create();
  // 片方が R2 を読んだ直後に、もう片方が最後まで進む
  const get: Bucket["get"] = async (key, options) => {
    const object = await records.get(key, options);
    assert.equal(await run({ at: NOW + 1 }), NOW + 1);
    return object;
  };
  assert.equal(await run({ bucket: { get } }), NOW);
  assert.deepEqual(await state(), [NOW + 1, String(NOW + 1), 0]);
  assert.equal(await run({ at: NOW + HOUR }), NOW + HOUR);
});
