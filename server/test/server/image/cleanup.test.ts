// 片付けの流れを、本物の SQL と、呼び出しを記録する偽の bucket で確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { type ImageId$, to_string } from "../../../build/dev/javascript/core/core/image_id.mjs";
import {
  type Result,
  Result$Error,
  Result$isOk,
  Result$Ok,
  Result$Ok$0,
} from "../../../build/dev/javascript/server/gleam.mjs";
import {
  clean,
  Report$Report$abandoned,
  Report$Report$failures,
  Report$Report$finished,
} from "../../../build/dev/javascript/server/server/image/cleanup.mjs";
import { Buckets$Buckets } from "../../../build/dev/javascript/server/server/image/delete.mjs";
import { check } from "../../../build/dev/javascript/server/server/image/last_run.mjs";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import { backend, migrate } from "../backend.ts";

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
  // 片付ける前に要る、D1 が過去に戻されていないことを確かめた印
  await exec("UPDATE health SET last_run_at = 1");
  const records: Bucket = {
    get: async () => ({ version: "", body: new Blob(["1"]).stream() }),
    put: async () => ({ etag: "", version: "", size: 1 }),
    head: async () => assert.fail(),
    delete: async () => assert.fail(),
  };
  async function createChecked(now: number) {
    const checked = await check(database, records, now);
    assert.ok(Result$isOk(checked));
    return Result$Ok$0(checked)!;
  }
  const erased: string[] = [];
  return {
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
    }: { now?: number; connection?: Database; fail?: (name: Name, id: string) => boolean; change?: string } = {}) {
      erased.length = 0;
      const [open, stopped, uploads] = NAMES.map((name): Erase => async (id) => {
        const target = toName(to_string(id));
        erased.push(`${name} ${target} ${(await images())[target]?.[0]}`);
        return fail(name, target) ? Result$Error("失敗") : Result$Ok(undefined);
      });
      const checked = await createChecked(now);
      await exec(change);
      const report = await clean(connection, Buckets$Buckets(open!, stopped!, uploads!), checked);
      return {
        finished: Report$Report$finished(report),
        abandoned: Report$Report$abandoned(report),
        failures: [...Report$Report$failures(report)],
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

test("準備中のまま 1 時間たち、最後の実行からも 1 時間たった画像だけを、削除中にして消す", async () => {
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
  assert.deepEqual([...erased].sort(), [...erasedFrom("a"), ...erasedFrom("b")].sort());
  assert.deepEqual(await images(), {
    a: ["deleting", NOW],
    b: ["deleting", NOW],
    c: [state, NOW - HOUR],
    d: [state, NOW - HOUR + 1],
    e: [state, NOW - HOUR + 1],
    f: [state, NOW - HOUR],
  });
  // 削除中にしてから 1 時間たつと、もう一度消してから、行を消す
  assert.equal((await clean({ now: NOW + HOUR - 1 })).finished, 0);
  assert.equal((await clean({ now: NOW + HOUR })).finished, 2);
  assert.deepEqual(erased.slice(0, 3), erasedFrom("a"));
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

test("途中で止まった画像を消せなくても、削除中になるので、次に片付けられる", async () => {
  const { clean, images } = await create({ a: { state: "preparing" } });
  assert.deepEqual(await clean({ fail: () => true }), {
    finished: 0,
    abandoned: 1,
    failures: ["公開用", "停止用", "検査前"].map((label) => `${toRowId("a")}: ${label}: 失敗`),
  });
  assert.deepEqual(await images(), { a: ["deleting", NOW] });
  assert.equal((await clean({ now: NOW + HOUR })).finished, 1);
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

test("1 回に片付ける枚数を限り、古いものから進める", async () => {
  const names = Array.from({ length: 21 }, (_, index) => String.fromCharCode(97 + index));
  const changed = (index: number) => NOW - HOUR - index;
  const { clean, images } = await create(
    Object.fromEntries(
      names.flatMap((name, index) => [
        [`d${name}`, { changed: changed(index) }],
        [`p${name}`, { state: "preparing", changed: changed(index) }],
      ]),
    ),
  );
  assert.deepEqual(await clean(), { finished: 20, abandoned: 20, failures: [] });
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
    { at: 0, finished: 0, abandoned: 1, label: "削除中の画像を探せない", left: { a: "deleting", b: "deleting" } },
    {
      at: 1,
      finished: 0,
      abandoned: 1,
      label: `${toRowId("a")}: 行を消せたか分からない`,
      left: { a: "deleting", b: "deleting" },
    },
    {
      at: 2,
      finished: 1,
      abandoned: 0,
      label: "途中で止まった画像を削除中にできたか分からない",
      left: { b: "preparing" },
    },
  ];
  for (const { at, finished, abandoned, label, left } of cases) {
    const { clean, images, total, database } = await create(rows);
    const report = await clean({ connection: breakAt(database, at) });
    assert.deepEqual(report, { finished, abandoned, failures: [`${label}: Error: D1 の失敗`] });
    assert.deepEqual(Object.fromEntries(Object.entries(await images()).map(([name, [state]]) => [name, state])), left);
    const count = Object.keys(left).length;
    assert.deepEqual(await total(), { image_count: count, bytes: count * 10 });
  }
});

test("D1 で確定した後に応答だけが失敗しても、合計を 2 回引かず、次の回に片付ける", async () => {
  const { clean, total, images, erased, database } = await create({ a: {}, b: { state: "preparing" } });
  assert.equal((await clean({ connection: breakAt(database, 1, true) })).finished, 0);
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
  const { clean, total, database } = await create({ a: {}, b: { changed: NOW } });
  const connection: Database = {
    prepare: (sql) => database.prepare(sql),
    async batch(statements) {
      const results = await database.batch(statements);
      // 探した直後に、別の回が片付ける
      if (results.length === 1 && results[0]!.results.length === 1) assert.equal((await clean()).finished, 1);
      return results;
    },
  };
  assert.deepEqual(await clean({ connection }), { finished: 0, abandoned: 0, failures: [] });
  assert.deepEqual(await total(), { image_count: 1, bytes: 10 });
});
