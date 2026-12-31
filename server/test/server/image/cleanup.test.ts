// 片付けの流れを、本物の SQL と、呼び出しを記録する偽の bucket で確かめる。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type ImageId$, to_string } from "../../../build/dev/javascript/core/core/image_id.mjs";
import { type Result, Result$Error, Result$Ok } from "../../../build/dev/javascript/server/gleam.mjs";
import {
  abandon,
  finish_deleting,
  finish_group,
  Progress$Progress$count,
  Progress$Progress$failures,
} from "../../../build/dev/javascript/server/server/image/cleanup.mjs";
import { Buckets$Buckets } from "../../../build/dev/javascript/server/server/image/delete.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import { backend, migrate } from "../backend.ts";
import { createChecked } from "./checked.ts";

const NOW = 1_800_000_000;
const HOUR = 3600;
const NAMES = ["public", "stopped", "uploads"] as const;

type Name = (typeof NAMES)[number];
type Erase = (id: ImageId$) => Promise<Result<undefined, string>>;
// run は、最後の実行を始めた日時。isEnded なら、その実行は終わっている
type Row = { state?: string; changed?: number; run?: number; isEnded?: boolean; bytes?: number };

// 画像の ID を a のような短い名前で書く
const toRowId = (name: string) => name.padEnd(26, "z");
const toName = (id: string) => id.replace(/z+$/, "");

async function create(rows: Record<string, Row>) {
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results;
  await exec("INSERT INTO accounts (id, is_allowed) VALUES (7, 1)");
  let total = 0;
  for (const [name, { state = "deleting", changed = NOW - HOUR, run, isEnded = false, bytes = 10 }] of Object.entries(
    rows,
  )) {
    total += bytes;
    const started = run === undefined ? "NULL, NULL" : `${isEnded ? "NULL" : "'run'"}, ${run}`;
    await exec(
      `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, run, run_started_at)
       VALUES ('${toRowId(name)}', 7, '${name}', 'lgtm', ${bytes}, '${state}', ${changed}, ${started})`,
    );
  }
  await exec(`UPDATE usage_total SET image_count = ${Object.keys(rows).length}, bytes = ${total}`);
  const images = async () =>
    Object.fromEntries(
      (await exec("SELECT id, state, state_changed_at FROM images ORDER BY id")).map((row) => [
        toName(String(row["id"])),
        [row["state"], row["state_changed_at"]],
      ]),
    );
  // 消そうとした画像と、そのときの行の状態
  const erased: string[] = [];
  // 組ごとの枚数
  const groups: number[] = [];
  return {
    groups,
    database,
    exec,
    images,
    erased,
    total: async () => ({ ...(await exec("SELECT image_count, bytes FROM usage_total"))[0] }),
    async clean({
      now = NOW,
      connection = database,
      fail = () => false,
      // 確かめた後、片付ける前に、D1 で実行する文
      change = "SELECT 1",
      // 画像を探した後、組の片付けを始める前に、D1 で実行する文
      changeBeforeGroup = "SELECT 1",
      // bucket から消している間に、D1 で実行する文
      changeWhileErasing = "SELECT 1",
    }: {
      now?: number;
      connection?: Database;
      fail?: (name: Name, id: string) => boolean;
      change?: string;
      changeBeforeGroup?: string;
      changeWhileErasing?: string;
    } = {}) {
      erased.length = 0;
      groups.length = 0;
      const [open, stopped, uploads] = NAMES.map((name): Erase => async (id) => {
        const target = toName(to_string(id));
        erased.push(`${name} ${target} ${(await images())[target]?.[0]}`);
        await exec(changeWhileErasing);
        return fail(name, target) ? Result$Error("失敗") : Result$Ok(undefined);
      });
      const checked = await createChecked(database, now);
      await exec(change);
      const buckets = Buckets$Buckets(open!, stopped!, uploads!);
      const finished = await finish_deleting(connection, checked, async (ids) => {
        groups.push([...ids].length);
        await exec(changeBeforeGroup);
        return finish_group(connection, ids, buckets, checked);
      });
      const abandoned = await abandon(connection, checked);
      return {
        finished: Progress$Progress$count(finished),
        abandoned: Progress$Progress$count(abandoned),
        failures: [finished, abandoned].flatMap((progress) => [...Progress$Progress$failures(progress)]),
      };
    },
  };
}

const erasedFrom = (name: string) => NAMES.map((bucket) => `${bucket} ${name} deleting`);

test("削除を始めて 1 時間たった画像だけを、3 つの bucket から消し直してから、行を消す", async () => {
  const { clean, images, erased, total } = await create({ a: { bytes: 3 }, b: { changed: NOW - HOUR + 1, bytes: 4 } });
  assert.deepEqual(await clean(), { finished: 1, abandoned: 0, failures: [] });
  assert.deepEqual(erased, erasedFrom("a"));
  assert.deepEqual(await images(), { b: ["deleting", NOW - HOUR + 1] });
  assert.deepEqual(await total(), { image_count: 1, bytes: 4 });
});

test("公開中や表示を止めた画像は、どれだけ古くても、行も画像も消さない", async () => {
  const states = ["published", "stopping", "stopped", "resuming"];
  const { clean, images, erased } = await create(
    Object.fromEntries(states.map((state, index) => [String(index), { state, changed: 0, run: 0 }])),
  );
  const rows = await images();
  assert.deepEqual(await clean(), { finished: 0, abandoned: 0, failures: [] });
  assert.deepEqual(erased, []);
  assert.deepEqual(await images(), rows);
});

test("準備中のまま 1 時間たち、最後の実行からも 1 時間たった画像だけを、削除中にし、その 1 時間後に消す", async () => {
  const state = "preparing";
  const { clean, images, erased } = await create({
    a: { state },
    b: { state, run: NOW - HOUR },
    c: { state, run: NOW - HOUR + 1 },
    d: { state, changed: NOW - HOUR + 1 },
    e: { state, changed: NOW - HOUR + 1, run: NOW - HOUR },
    f: { state, run: NOW - HOUR + 1, isEnded: true },
  });
  assert.deepEqual(await clean(), { finished: 0, abandoned: 2, failures: [] });
  assert.deepEqual(erased, []);
  assert.deepEqual(await images(), {
    a: ["deleting", NOW],
    b: ["deleting", NOW],
    c: [state, NOW - HOUR],
    d: [state, NOW - HOUR + 1],
    e: [state, NOW - HOUR + 1],
    f: [state, NOW - HOUR],
  });
  assert.equal((await clean({ now: NOW + HOUR - 1 })).finished, 0);
  assert.deepEqual(erased, []);
  assert.equal((await clean({ now: NOW + HOUR })).finished, 2);
  assert.deepEqual(erased, [...erasedFrom("a"), ...erasedFrom("b")]);
});

test("どれか 1 つの bucket から消せなければ、行を残し、ほかの画像は続ける。次の回にやり直す", async () => {
  const labels = { public: "公開用", stopped: "停止用", uploads: "検査前" };
  for (const name of NAMES) {
    const { clean, images, erased, total } = await create({ a: { changed: 0 }, b: {} });
    const report = await clean({ fail: (bucket, id) => bucket === name && id === "a" });
    assert.deepEqual(report, { finished: 1, abandoned: 0, failures: [`${toRowId("a")}: ${labels[name]}: 失敗`] });
    assert.deepEqual(erased, [...erasedFrom("a"), ...erasedFrom("b")]);
    assert.deepEqual(await images(), { a: ["deleting", 0] });
    assert.deepEqual(await total(), { image_count: 1, bytes: 10 });
    assert.equal((await clean()).finished, 1);
    assert.deepEqual(await images(), {});
  }
});

test("いつも消せない 1 枚があっても、ほかの画像は、その回と次の回に全部片付く", async () => {
  // 消せない画像がいちばん古いので、毎回選ばれる。大きさは全部違う
  const names = Array.from({ length: 25 }, (_, index) => String.fromCharCode(97 + index));
  for (const name of NAMES) {
    const { clean, images, total } = await create(
      Object.fromEntries(names.map((id, index) => [id, { changed: index, bytes: 2 ** index }])),
    );
    const fail = (bucket: Name, id: string) => bucket === name && id === "a";
    assert.equal((await clean({ fail })).finished, 19);
    // 残るのは、a と、20 枚に入らなかった 5 枚
    assert.deepEqual(Object.keys(await images()), ["a", ...names.slice(20)]);
    assert.deepEqual(await total(), { image_count: 6, bytes: 1 + 2 ** 25 - 2 ** 20 });
    for (const finished of [5, 0]) {
      const report = await clean({ fail });
      assert.equal(report.finished, finished);
      assert.equal(report.failures.length, 1);
      assert.deepEqual(await images(), { a: ["deleting", 0] });
      assert.deepEqual(await total(), { image_count: 1, bytes: 1 });
    }
  }
});

test("bucket から消している間に片付けてよくなった画像の行は、消さない", async () => {
  const { clean, images, erased, total } = await create({ a: { bytes: 3 }, b: { changed: NOW, bytes: 4 } });
  const changeWhileErasing = `UPDATE images SET state_changed_at = 0 WHERE request_key = 'b'`;
  assert.deepEqual(await clean({ changeWhileErasing }), { finished: 1, abandoned: 0, failures: [] });
  assert.deepEqual(erased, erasedFrom("a"));
  assert.deepEqual(await images(), { b: ["deleting", 0] });
  assert.deepEqual(await total(), { image_count: 1, bytes: 4 });
});

// 飛ばした画像のログ。呼ぶたびに空にする
function watchSkipped(t: TestContext) {
  const { mock } = t.mock.method(console, "info", () => {});
  return () => {
    const lines = mock.calls.map((call) => call.arguments);
    mock.resetCalls();
    return lines;
  };
}
const skippedLine = (...names: string[]) => ["消さずに飛ばした", names.map(toRowId).join("、")];

test("探した後で削除中でなくなった画像は、bucket からも行も消さず、同じ組のほかの画像は片付ける", async (t) => {
  const skipped = watchSkipped(t);
  const target = `WHERE id = '${toRowId("a")}'`;
  for (const [change, left] of [
    [`UPDATE images SET state = 'published' ${target}`, { a: ["published", 0] }],
    // 古い準備中の画像は、同じ回の後の手順が削除中にする
    [`UPDATE images SET state = 'preparing' ${target}`, { a: ["deleting", NOW] }],
    [`UPDATE images SET state_changed_at = ${NOW - HOUR + 1} ${target}`, { a: ["deleting", NOW - HOUR + 1] }],
    [`DELETE FROM images ${target}`, {}],
  ] as const) {
    const { clean, images, erased, total } = await create({ a: { changed: 0, bytes: 3 }, b: { bytes: 4 } });
    const report = await clean({ changeBeforeGroup: change });
    assert.deepEqual(report.failures, [], change);
    assert.equal(report.finished, 1, change);
    assert.deepEqual(erased, erasedFrom("b"), change);
    assert.deepEqual(await images(), left, change);
    assert.deepEqual(await total(), { image_count: 1, bytes: 3 }, change);
    assert.deepEqual(skipped(), [skippedLine("a")], change);
  }
});

test("組の全部が削除中でなくなっていたら、何も消さず、全部の ID をログに書く", async (t) => {
  const skipped = watchSkipped(t);
  const { clean, images, erased, total } = await create({ a: { changed: 0 }, b: {} });
  const report = await clean({ changeBeforeGroup: "UPDATE images SET state = 'published'" });
  assert.deepEqual(report, { finished: 0, abandoned: 0, failures: [] });
  assert.deepEqual(erased, []);
  assert.deepEqual(await images(), { a: ["published", 0], b: ["published", NOW - HOUR] });
  assert.deepEqual(await total(), { image_count: 2, bytes: 20 });
  assert.deepEqual(skipped(), [skippedLine("a", "b")]);
});

test("飛ばした画像が、ほかの画像を消している間にまた削除中になっても、行を残す", async (t) => {
  watchSkipped(t);
  const { clean, images, erased, total } = await create({ a: { changed: 0, bytes: 3 }, b: { bytes: 4 } });
  const setState = (state: string) => `UPDATE images SET state = '${state}' WHERE id = '${toRowId("a")}'`;
  const report = await clean({ changeBeforeGroup: setState("published"), changeWhileErasing: setState("deleting") });
  assert.deepEqual(report, { finished: 1, abandoned: 0, failures: [] });
  assert.deepEqual(erased, erasedFrom("b"));
  assert.deepEqual(await images(), { a: ["deleting", 0] });
  assert.deepEqual(await total(), { image_count: 1, bytes: 3 });
});

test("探した後で運営者が片付けを止めたら、残りの組は何も消さない", async (t) => {
  const skipped = watchSkipped(t);
  const rows = { a: { changed: 0 }, b: { changed: 1 }, c: { changed: 2 }, d: { changed: 3 } };
  for (const stop of [
    "UPDATE health SET last_run_at = 0",
    `UPDATE health SET last_run_at = ${NOW - 1}`,
    "DELETE FROM health",
  ]) {
    const before = await create(rows);
    assert.deepEqual(await before.clean({ changeBeforeGroup: stop }), { finished: 0, abandoned: 0, failures: [] });
    assert.deepEqual(before.erased, [], stop);
    assert.deepEqual(Object.keys(await before.images()), ["a", "b", "c", "d"], stop);
    assert.deepEqual(skipped(), [skippedLine("a", "b", "c"), skippedLine("d")], stop);

    // 1 つ目の組を消している間に止めたら、その組は終え、次の組から消さない
    const during = await create(rows);
    assert.deepEqual(await during.clean({ changeWhileErasing: stop }), { finished: 3, abandoned: 0, failures: [] });
    assert.deepEqual(during.erased, ["a", "b", "c"].flatMap(erasedFrom), stop);
    assert.deepEqual(await during.images(), { d: ["deleting", 3] }, stop);
    assert.deepEqual(await during.total(), { image_count: 1, bytes: 10 }, stop);
    assert.deepEqual(skipped(), [skippedLine("d")], stop);
  }
  // 重なって動いた別の回が、日時を先に進めたときは続ける
  const { clean } = await create(rows);
  assert.equal((await clean({ changeBeforeGroup: `UPDATE health SET last_run_at = ${NOW + 1}` })).finished, 4);
  assert.deepEqual(skipped(), []);
});

test("2 枚を続けて消せなければ、両方の理由を返す", async () => {
  const { clean, images } = await create({ a: { changed: 0 }, b: { changed: 1 }, c: { changed: 2 } });
  assert.deepEqual(await clean({ fail: (bucket, id) => bucket === "public" && id !== "c" }), {
    finished: 1,
    abandoned: 0,
    failures: ["a", "b"].map((id) => `${toRowId(id)}: 公開用: 失敗`),
  });
  assert.deepEqual(await images(), { a: ["deleting", 0], b: ["deleting", 1] });
});

test("ID の形が違う行があっても、その行だけを飛ばし、理由に ID を入れる", async () => {
  const reason = "画像の ID の形が違う";
  for (const state of ["deleting", "preparing"]) {
    const { clean, images, exec, total } = await create({ a: { state, changed: 0 }, b: { state } });
    await exec(`UPDATE images SET id = 'BROKEN' WHERE id = '${toRowId("a")}'`);
    assert.deepEqual((await clean()).failures, [`BROKEN: ${reason}`]);
    if (state === "preparing") {
      assert.deepEqual(await images(), { BROKEN: ["deleting", NOW], b: ["deleting", NOW] });
      assert.deepEqual((await clean({ now: NOW + HOUR })).failures, [`BROKEN: ${reason}`]);
    }
    assert.deepEqual(Object.keys(await images()), ["BROKEN"]);
    assert.deepEqual(await total(), { image_count: 1, bytes: 10 });
  }
});

test("1 回に片付ける枚数を限り、古いものから、3 枚ずつの組で進める", async () => {
  const names = Array.from({ length: 21 }, (_, index) => String.fromCharCode(97 + index));
  const changed = (index: number) => NOW - HOUR - index;
  const { clean, images, groups } = await create(
    Object.fromEntries(
      names.flatMap((name, index) => [
        [`d${name}`, { changed: changed(index) }],
        [`p${name}`, { state: "preparing", changed: changed(index) }],
      ]),
    ),
  );
  assert.deepEqual(await clean(), { finished: 20, abandoned: 20, failures: [] });
  assert.deepEqual(groups, [3, 3, 3, 3, 3, 3, 2]);
  const rows = await images();
  assert.deepEqual(rows["da"], ["deleting", changed(0)]);
  assert.deepEqual(rows["pa"], ["preparing", changed(0)]);
  assert.equal(Object.keys(rows).length, 22);
  assert.deepEqual(await clean(), { finished: 1, abandoned: 1, failures: [] });
});

test("確かめた後で D1 が過去に戻されたら、準備中の画像を片付けない", async () => {
  const state = "preparing";
  for (const change of [`UPDATE health SET last_run_at = ${NOW - 1}`, "DELETE FROM health"]) {
    const { clean, images, erased } = await create({ a: { state } });
    assert.deepEqual(await clean({ change }), { finished: 0, abandoned: 0, failures: [] });
    assert.deepEqual(erased, []);
    assert.deepEqual(await images(), { a: [state, NOW - HOUR] });
  }
  // 重なって動いた別の回が、日時を先に進めたときは続ける
  const { clean } = await create({ a: { state } });
  assert.equal((await clean({ change: `UPDATE health SET last_run_at = ${NOW + 1}` })).abandoned, 1);
});

// D1 の、at 番目の呼び出しだけを失敗させる。isDone なら、実行した後に応答だけを失敗させる
function breakAt(database: Database, at: number, isDone = false): Database {
  let count = 0;
  return {
    prepare: (sql) => database.prepare(sql),
    async batch(statements) {
      if (count++ !== at) return database.batch(statements);
      if (isDone) await database.batch(statements);
      throw new Error("D1 の失敗");
    },
  };
}

test("D1 が失敗したら理由を返し、できる分は続ける", async () => {
  const rows: Record<string, Row> = { a: {}, b: { state: "preparing" } };
  const cases = [
    {
      at: 0,
      finished: 0,
      abandoned: 1,
      label: "削除中の画像を探せない",
      left: { a: "deleting", b: "deleting" },
      erased: [],
    },
    {
      at: 1,
      finished: 0,
      abandoned: 1,
      label: `${toRowId("a")}: 消してよいか分からない`,
      left: { a: "deleting", b: "deleting" },
      erased: [],
    },
    {
      at: 2,
      finished: 0,
      abandoned: 1,
      label: `${toRowId("a")}: 行を消せたか分からない`,
      left: { a: "deleting", b: "deleting" },
    },
    {
      at: 3,
      finished: 1,
      abandoned: 0,
      label: "途中で止まった画像を削除中にできたか分からない",
      left: { b: "preparing" },
    },
  ];
  for (const { at, finished, abandoned, label, left, erased = erasedFrom("a") } of cases) {
    const { clean, images, total, database, ...rest } = await create(rows);
    const report = await clean({ connection: breakAt(database, at) });
    assert.deepEqual(rest.erased, erased, label);
    assert.deepEqual(report, { finished, abandoned, failures: [`${label}: Error: D1 の失敗`] });
    assert.deepEqual(Object.fromEntries(Object.entries(await images()).map(([name, [state]]) => [name, state])), left);
    const count = Object.keys(left).length;
    assert.deepEqual(await total(), { image_count: count, bytes: count * 10 });
  }
});

test("bucket と D1 の両方が失敗したら、両方の理由を返す", async () => {
  const { clean, images, total, database } = await create({ a: { changed: 0 }, b: {} });
  const fail = (bucket: Name, id: string) => bucket === "public" && id === "a";
  assert.deepEqual(await clean({ fail, connection: breakAt(database, 2) }), {
    finished: 0,
    abandoned: 0,
    failures: [`${toRowId("a")}: 公開用: 失敗`, `${toRowId("b")}: 行を消せたか分からない: Error: D1 の失敗`],
  });
  assert.deepEqual(Object.keys(await images()), ["a", "b"]);
  assert.deepEqual(await total(), { image_count: 2, bytes: 20 });
});

test("D1 で確定した後に応答だけが失敗しても、合計を 2 回引かず、次の回に片付ける", async () => {
  const { clean, total, images, erased, database } = await create({ a: {}, b: { state: "preparing" } });
  assert.equal((await clean({ connection: breakAt(database, 2, true) })).finished, 0);
  assert.deepEqual(await total(), { image_count: 1, bytes: 10 });

  const other = await create({ b: { state: "preparing" } });
  await other.clean({ connection: breakAt(other.database, 1, true) });
  assert.deepEqual(other.erased, []);
  assert.deepEqual(await other.images(), { b: ["deleting", NOW] });
  assert.equal((await other.clean({ now: NOW + HOUR })).finished, 1);

  assert.equal((await clean({ now: NOW + HOUR })).finished, 1);
  assert.deepEqual(erased, erasedFrom("b"));
  assert.deepEqual(await images(), {});
  assert.deepEqual(await total(), { image_count: 0, bytes: 0 });
});

test("重なって動いた別の回が先に行を消していたら、数えず、合計も引かない", async () => {
  const { clean, erased, images, total } = await create({ a: { changed: 0, bytes: 3 }, b: { bytes: 4 } });
  // a を bucket から消し始めた直後に、別の回が a の行を消す
  const changeWhileErasing = `DELETE FROM images WHERE id = '${toRowId("a")}'`;
  assert.deepEqual(await clean({ changeWhileErasing }), { finished: 1, abandoned: 0, failures: [] });
  assert.deepEqual(erased, ["public a deleting", "stopped a undefined", "uploads a undefined", ...erasedFrom("b")]);
  assert.deepEqual(await images(), {});
  // この回が引くのは、b の分だけ
  assert.deepEqual(await total(), { image_count: 1, bytes: 3 });
});
