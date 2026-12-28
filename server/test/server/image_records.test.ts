// D1 の代わりに、migration を適用したメモリ上の SQLite を使う。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { type Result, Result$Error$0, Result$isOk, Result$Ok$0 } from "../../build/dev/javascript/server/gleam.mjs";
import {
  type Database,
  endRun,
  finishDeleting,
  publish,
  reject,
  type Request,
  reserve,
  startDeleting,
  startRun,
} from "../../build/dev/javascript/server/server/image_records.ts";

// 本物の D1 も渡せることを、型で確かめる
export const accept = (database: D1Database): Database => database;

const MIGRATIONS = join(import.meta.dirname, "../../migrations");
// 日本時間の 2026-01-31 23:00
const NOW = Date.UTC(2026, 0, 31, 14) / 1000;
const HOUR = 60 * 60;
const ACCOUNT = 7;
const OTHER = 8;

type Value = string | number;

class Statement {
  readonly sql: string;
  readonly values: Value[];
  constructor(sql: string, values: Value[] = []) {
    this.sql = sql;
    this.values = values;
  }
  bind(...values: Value[]) {
    return new Statement(this.sql, values);
  }
}

// ACCOUNT だけが発行でき、1 日に 2 枚、合計 100 バイトまで
function create() {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS).sort()) sqlite.exec(readFileSync(join(MIGRATIONS, name), "utf8"));
  sqlite.exec(`
    INSERT INTO accounts (id, is_allowed) VALUES (${ACCOUNT}, 1), (${OTHER}, 0);
    INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 2, 100);
  `);
  const database: Database = {
    prepare: (sql) => new Statement(sql),
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => {
          assert.ok(statement instanceof Statement);
          return { results: sqlite.prepare(statement.sql).all(...statement.values) };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const all = (sql: string) =>
    sqlite
      .prepare(sql)
      .all()
      .map((row) => Object.values(row));
  return {
    database,
    sqlite,
    reserve: (id: string, changes: Partial<Request> = {}) =>
      reserve(database, { id, accountId: ACCOUNT, requestKey: id, phrase: "lgtm", bytes: 10, now: NOW, ...changes }),
    // 日付ごとの枚数と、合計の枚数と容量
    usage: () => [
      all("SELECT day, image_count FROM usage_daily ORDER BY day"),
      all("SELECT image_count, bytes FROM usage_total")[0],
    ],
    state: (id: string) => all(`SELECT state FROM images WHERE id = '${id}'`)[0]?.[0],
  };
}

// 成功か失敗の値の、型の名前と中身
function show<T, E>(result: Result<T, E>) {
  const value: unknown = Result$isOk(result) ? Result$Ok$0(result) : Result$Error$0(result);
  if (typeof value !== "object" || value === null) return "Ok";
  return [value.constructor.name, ...Object.values(value)].join(" ");
}

const GIF = { width: 480, height: 270, frameCount: 12 };

test("枠を取ると、その日の枚数と合計が増える", async () => {
  const { reserve, state, usage } = create();
  assert.equal(show(await reserve("a")), "Prepared a");
  assert.equal(state("a"), "preparing");
  assert.deepEqual(usage(), [[["2026-01-31", 1]], [1, 10]]);
});

test("同じ番号を送り直しても、枠は 1 つしか使わない", async () => {
  const { database, reserve, usage } = create();
  await reserve("a", { requestKey: "k" });
  assert.equal(show(await reserve("b", { requestKey: "k" })), "Prepared a");
  assert.equal(show(await reserve("c", { requestKey: "k", bytes: 11 })), "KeyUsed");
  await startRun(database, { id: "a", runId: "r", now: NOW });
  assert.equal(await publish(database, { id: "a", runId: "r", ...GIF, now: NOW }), true);
  assert.equal(show(await reserve("d", { requestKey: "k" })), "AlreadyPublished a");
  assert.deepEqual(usage(), [[["2026-01-31", 1]], [1, 10]]);
});

test("ほかのアカウントの同じ番号とは別の画像にし、枚数も別に数える", async () => {
  const { reserve, sqlite } = create();
  sqlite.exec("UPDATE accounts SET is_allowed = 1");
  await reserve("a", { requestKey: "k" });
  await reserve("b");
  assert.equal(show(await reserve("c")), "DailyLimitReached");
  assert.equal(show(await reserve("c", { requestKey: "k", accountId: OTHER })), "Prepared c");
});

test("1 日の枚数は、日本時間の日付が変わると 0 から数える", async () => {
  const { reserve, usage } = create();
  await reserve("a");
  await reserve("b");
  assert.equal(show(await reserve("c")), "DailyLimitReached");
  assert.equal(show(await reserve("c", { now: NOW + HOUR - 1 })), "DailyLimitReached");
  assert.equal(show(await reserve("c", { now: NOW + HOUR })), "Prepared c");
  // UTC の日付が変わっても、続きから数える
  assert.equal(show(await reserve("d", { now: NOW + 10 * HOUR })), "Prepared d");
  assert.equal(show(await reserve("e", { now: NOW + 10 * HOUR })), "DailyLimitReached");
  assert.deepEqual(usage(), [
    [
      ["2026-01-31", 2],
      ["2026-02-01", 2],
    ],
    [4, 40],
  ]);
});

test("残り 1 枚のときに 20 件を送ると、1 件だけ枠を取れる", async () => {
  const { reserve, usage } = create();
  await reserve("a");
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => reserve(`b${i}`)));
  assert.equal(results.filter((result) => Result$isOk(result)).length, 1);
  assert.deepEqual(usage(), [[["2026-01-31", 2]], [2, 20]]);
});

test("合計の容量は、上限ちょうどまで使える", async () => {
  const { reserve, usage } = create();
  await reserve("a", { bytes: 90 });
  assert.equal(show(await reserve("b", { bytes: 11 })), "TotalLimitReached");
  assert.equal(show(await reserve("b")), "Prepared b");
  assert.deepEqual(usage(), [[["2026-01-31", 2]], [2, 100]]);
});

test("許可がないか、発行が止まっているか、設定がなければ、何も足さずに断る", async () => {
  const cases: [string, Partial<Request>, string][] = [
    ["", { accountId: OTHER }, "NotAllowed"],
    ["", { accountId: 9 }, "NotAllowed"],
    ["UPDATE settings SET is_stopped = 1", {}, "Stopped"],
    [`UPDATE settings SET stopped_until = ${NOW + 1}`, {}, "Stopped"],
    ["DELETE FROM settings", {}, "NotConfigured"],
  ];
  for (const [sql, changes, expected] of cases) {
    const { reserve, sqlite, usage } = create();
    sqlite.exec(sql);
    assert.equal(show(await reserve("a", changes)), expected, sql);
    assert.deepEqual(usage(), [[], [0, 0]], sql);
  }
});

test("自動で止めた発行は、決めた日時になると再開する", async () => {
  const { reserve, sqlite } = create();
  sqlite.exec(`UPDATE settings SET stopped_until = ${NOW}`);
  assert.equal(show(await reserve("a")), "Prepared a");
});

test("同じ番号の実行は 1 つずつ進め、3 回まで試せる", async () => {
  const { database, reserve, state } = create();
  await reserve("a");
  const start = async (runId: string, now = NOW) => show(await startRun(database, { id: "a", runId, now }));
  assert.equal(await start("r1"), "Ok");
  assert.equal(await start("r2"), "Running");
  // ほかの実行は終えられない
  await endRun(database, { id: "a", runId: "r2" });
  assert.equal(await start("r2"), "Running");
  await endRun(database, { id: "a", runId: "r1" });
  assert.equal(await start("r2"), "Ok");
  // 止まったままの実行は、5 分たつと引き継げる
  assert.equal(await start("r3", NOW + 299), "Running");
  assert.equal(await start("r3", NOW + 300), "Ok");
  // 3 回目が動いている間は、使い切ったとは返さない
  assert.equal(await start("r4", NOW + 599), "Running");
  assert.equal(await start("r4", NOW + 600), "TooManyTries");
  // 使い切ったと返した後は、遅れた実行も公開にできない
  assert.equal(await publish(database, { id: "a", runId: "r3", ...GIF, now: NOW + 600 }), false);
  assert.equal(state("a"), "preparing");
  assert.equal(show(await startRun(database, { id: "none", runId: "r", now: NOW })), "NotPreparing");
});

test("失敗を 3 回終えると、すぐに使い切ったと返す", async () => {
  const { database, reserve } = create();
  await reserve("a");
  for (const runId of ["r1", "r2", "r3"]) {
    assert.equal(show(await startRun(database, { id: "a", runId, now: NOW })), "Ok");
    await endRun(database, { id: "a", runId });
  }
  assert.equal(show(await startRun(database, { id: "a", runId: "r4", now: NOW })), "TooManyTries");
});

test("引き継がれた実行は公開にできず、引き継いだ実行だけができる", async () => {
  const { database, reserve } = create();
  await reserve("a");
  await startRun(database, { id: "a", runId: "r1", now: NOW });
  await startRun(database, { id: "a", runId: "r2", now: NOW + 300 });
  const finish = (runId: string) => publish(database, { id: "a", runId, ...GIF, now: NOW + 301 });
  assert.equal(await finish("r1"), false);
  assert.equal(await finish("r2"), true);
  // 公開にした応答が届かずに、もう一度呼んだとき
  assert.equal(await finish("r2"), true);
});

test("準備中でない画像の実行の番号は変えない", async () => {
  const { database, reserve, sqlite } = create();
  await reserve("a");
  await startRun(database, { id: "a", runId: "r", now: NOW });
  sqlite.exec("UPDATE images SET state = 'stopping'");
  assert.equal(show(await startRun(database, { id: "a", runId: "r2", now: NOW + HOUR })), "NotPreparing");
  assert.equal(sqlite.prepare("SELECT run FROM images").get()?.["run"], "r");
});

test("公開にすると、確かめた大きさと日時が残る", async () => {
  const { database, reserve, sqlite } = create();
  await reserve("a");
  await startRun(database, { id: "a", runId: "r", now: NOW });
  assert.equal(await publish(database, { id: "a", runId: "r", ...GIF, now: NOW + 5 }), true);
  const row = sqlite.prepare("SELECT * FROM images").get();
  assert.deepEqual(
    { ...row },
    {
      ...{ id: "a", account_id: ACCOUNT, request_key: "a", phrase: "lgtm", bytes: 10 },
      ...{ width: 480, height: 270, frame_count: 12, state: "published" },
      ...{ state_changed_at: NOW + 5, published_at: NOW + 5, put_count: 2, run: null, run_started_at: NOW },
    },
  );
  assert.equal(show(await startRun(database, { id: "a", runId: "r", now: NOW })), "NotPreparing");
});

test("発行の途中で状況が変わったら、公開にしない", async () => {
  const cases = [
    // 許可のあるアカウントが、ほかにあるとき
    "UPDATE accounts SET is_allowed = 1 - is_allowed",
    "UPDATE settings SET is_stopped = 1",
    `UPDATE settings SET stopped_until = ${NOW + 1}`,
    "DELETE FROM settings",
    "UPDATE images SET run = 'other'",
    "UPDATE images SET state = 'deleting'",
  ];
  for (const sql of cases) {
    const { database, reserve, sqlite, state } = create();
    await reserve("a");
    await startRun(database, { id: "a", runId: "r", now: NOW });
    sqlite.exec(sql);
    const before = state("a");
    assert.equal(await publish(database, { id: "a", runId: "r", ...GIF, now: NOW }), false, sql);
    assert.equal(state("a"), before, sql);
  }
});

test("GIF の形が違って断った番号は、もう使えない", async () => {
  const { database, reserve, state } = create();
  await reserve("a");
  await startRun(database, { id: "a", runId: "r", now: NOW });
  await reject(database, { id: "a", runId: "other", now: NOW });
  assert.equal(state("a"), "preparing");
  await reject(database, { id: "a", runId: "r", now: NOW });
  assert.equal(state("a"), "deleting");
  assert.equal(show(await reserve("b", { requestKey: "a" })), "KeyUsed");
  // すでに削除を始めていれば、始めた日時を変えない
  await reject(database, { id: "a", runId: "r", now: NOW + 10 });
  assert.equal(await finishDeleting(database, { id: "a", now: NOW + HOUR }), true);
});

test("本人の画像だけを、どの状態からでも削除できる", async () => {
  for (const from of ["preparing", "published", "stopping", "stopped", "resuming"]) {
    const { database, reserve, sqlite, state } = create();
    await reserve("a");
    sqlite.exec(`UPDATE images SET state = '${from}'`);
    assert.equal(await startDeleting(database, { id: "a", accountId: OTHER, now: NOW }), false);
    assert.equal(await startDeleting(database, { id: "none", accountId: ACCOUNT, now: NOW }), false);
    assert.equal(state("a"), from);
    assert.equal(await startDeleting(database, { id: "a", accountId: ACCOUNT, now: NOW }), true);
    assert.equal(state("a"), "deleting");
  }
});

test("削除を始めて 1 時間たつと行を消し、合計だけを減らす", async () => {
  const { database, reserve, state, usage } = create();
  await reserve("a");
  await reserve("b", { bytes: 20 });
  const finish = (now: number) => finishDeleting(database, { id: "a", now });
  assert.equal(await finish(NOW + HOUR), false);
  await startDeleting(database, { id: "a", accountId: ACCOUNT, now: NOW });
  // もう一度削除しても、待つ時間は延びない
  assert.equal(await startDeleting(database, { id: "a", accountId: ACCOUNT, now: NOW + 10 }), true);
  assert.equal(await finish(NOW + HOUR - 1), false);
  assert.deepEqual(usage(), [[["2026-01-31", 2]], [2, 30]]);
  assert.equal(await finish(NOW + HOUR), true);
  assert.equal(state("a"), undefined);
  assert.equal(await finish(NOW + HOUR), false);
  assert.deepEqual(usage(), [[["2026-01-31", 2]], [1, 20]]);
});

test("合計がずれていても、行を消せる", async () => {
  const { database, reserve, sqlite, usage } = create();
  await reserve("a");
  sqlite.exec("UPDATE usage_total SET image_count = 0, bytes = 3");
  await startDeleting(database, { id: "a", accountId: ACCOUNT, now: NOW });
  assert.equal(await finishDeleting(database, { id: "a", now: NOW + HOUR }), true);
  assert.deepEqual(usage()[1], [0, 0]);
});

test("途中の文が失敗したら、枠も枚数も元のまま", async () => {
  const { reserve, sqlite, state, usage } = create();
  sqlite.exec(
    "DROP TABLE usage_daily; CREATE TABLE usage_daily (account_id, day, image_count CHECK (image_count > 1))",
  );
  await assert.rejects(reserve("a"));
  assert.equal(state("a"), undefined);
  assert.deepEqual(usage(), [[], [0, 0]]);
});
