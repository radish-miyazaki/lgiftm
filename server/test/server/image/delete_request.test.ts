// 削除の要求を API の Worker に送り、応答と、D1 と 3 つの bucket に残るものを確かめる。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";
import { hash } from "../../../build/dev/javascript/server/server/platform/secret.ts";
import { BROKEN_DATABASE, createEnv, ORIGIN, send } from "../api_env.ts";
import { backend, migrate } from "../backend.ts";

const ID = "abcdefghijklmnopqrstuvwxyz";
const OTHER_ID = "bcdefghijklmnopqrstuvwxyz2";
const NAMES = ["IMAGES", "STOPPED", "UPLOADS"] as const;
type Name = (typeof NAMES)[number];

const SCREEN_HEADERS = { origin: ORIGIN, "content-type": "application/json" };
const COOKIE = { cookie: "__Host-session=session-value" };

type Options = {
  id?: string;
  headers?: Record<string, string>;
  waitUntil?: (promise: Promise<unknown>) => void;
};

// 7 がログインしていて、ID の画像を持つ。OTHER_ID は 8 の画像。どちらも 3 つの bucket にある
async function create(t: TestContext) {
  const { mock: log } = t.mock.method(console, "error", () => {});
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results.map(Object);
  await exec("INSERT INTO accounts (id, is_allowed) VALUES (7, 1), (8, 1)");
  await exec(
    `INSERT INTO sessions (hash, account_id, expires_at) VALUES ('${await hash("session-value")}', 7, 4000000000)`,
  );
  await exec(
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
     VALUES ('${ID}', 7, 'a', 'lgtm', 10, 'published', 1, 1), ('${OTHER_ID}', 8, 'b', 'lgtm', 10, 'published', 1, 1)`,
  );
  const keys = (id: string) => [`IMAGES/i/${id}.gif`, `STOPPED/i/${id}.gif`, `UPLOADS/upload/${id}.gif`];
  const stored = new Set([ID, OTHER_ID].flatMap(keys));
  const env = createEnv(database);
  // 消す前に呼ぶ処理。例外を投げると、消せない
  const before: Partial<Record<Name, () => Promise<void>>> = {};
  for (const name of NAMES) {
    const bucket: Bucket = {
      ...env[name],
      async delete(key) {
        await before[name]?.();
        assert.ok(typeof key === "string");
        stored.delete(`${name}/${key}`);
      },
    };
    env[name] = bucket;
  }
  return {
    env,
    exec,
    before,
    database,
    stored: () => [...stored].sort(),
    rest: (...ids: string[]) => ids.flatMap(keys).sort(),
    images: async () => (await exec("SELECT id, state FROM images ORDER BY id")).map(({ id, state }) => [id, state]),
    log: () => log.calls.map((call) => call.arguments),
    async remove({ id = ID, headers = { ...SCREEN_HEADERS, ...COOKIE }, waitUntil }: Options = {}) {
      const response = await send(
        new Request(`${ORIGIN}/api/images/${id}`, { method: "DELETE", headers }),
        env,
        waitUntil,
      );
      assert.equal(response.headers.get("cache-control"), "no-store");
      return [response.status, await response.text()];
    },
  };
}

const failWith = (reason: string) => async () => {
  throw new Error(reason);
};

test("招待を外されていても、本人の画像を 3 つの bucket から消し、送り直しても同じ応答を返す", async (t) => {
  const { remove, exec, stored, rest, images, log } = await create(t);
  await exec("UPDATE accounts SET is_allowed = 0 WHERE id = 7");
  const countWrites = async () => (await exec("SELECT total_changes() AS count"))[0].count;
  // 送り直したときは、行を書き直さない
  for (const written of [1, 0]) {
    const before = await countWrites();
    assert.deepEqual(await remove(), [204, ""]);
    assert.equal((await countWrites()) - before, written);
    assert.deepEqual(stored(), rest(OTHER_ID));
    assert.deepEqual(await images(), [
      [ID, "deleting"],
      [OTHER_ID, "published"],
    ]);
  }
  const now = Date.now() / 1000;
  const [row] = await exec(`SELECT state_changed_at FROM images WHERE id = '${ID}'`);
  // ミリ秒ではなく、秒で書く
  assert.ok(row.state_changed_at <= now && row.state_changed_at > now - 60);
  assert.deepEqual(log(), []);
});

test("ほかの人の画像、ない画像、形の違う ID は、同じ応答にし、何も消さない", async (t) => {
  const { remove, stored, rest, images, log } = await create(t);
  const before = await images();
  const ids = [
    OTHER_ID,
    "z".repeat(26),
    "",
    "a",
    ID.toUpperCase(),
    `${ID}.gif`,
    `${ID}/`,
    `x/${ID}`,
    `%61${ID.slice(1)}`,
  ];
  for (const id of ids) assert.deepEqual(await remove({ id }), [404, ""], id);
  assert.deepEqual(stored(), rest(ID, OTHER_ID));
  assert.deepEqual(await images(), before);
  assert.deepEqual(log(), []);
});

test("画面からの要求で、ログインしていると分かるまで、D1 と bucket に何も書かない", async (t) => {
  const { remove, env, exec, database, stored, rest, images, log } = await create(t);
  const before = await images();
  env.DATABASE = BROKEN_DATABASE;
  for (const headers of [
    COOKIE,
    { ...COOKIE, ...SCREEN_HEADERS, origin: "https://other.example" },
    { ...COOKIE, ...SCREEN_HEADERS, origin: "https://images.screen.example" },
    { ...COOKIE, ...SCREEN_HEADERS, "content-type": "text/plain" },
    { ...COOKIE, origin: ORIGIN },
  ]) {
    assert.deepEqual(await remove({ headers }), [403, ""]);
  }
  assert.deepEqual(await remove(), [500, '{"error":"failed"}']);
  assert.deepEqual(log(), [["API が失敗した", "Error: D1 につながらない"]]);

  env.DATABASE = database;
  const refused = [401, '{"error":"not-logged-in"}'];
  assert.deepEqual(await remove({ headers: SCREEN_HEADERS }), refused);
  assert.deepEqual(await remove({ headers: { ...SCREEN_HEADERS, cookie: "__Host-session=other" } }), refused);
  await exec("UPDATE sessions SET expires_at = 1");
  assert.deepEqual(await remove(), refused);
  assert.deepEqual(stored(), rest(ID, OTHER_ID));
  assert.deepEqual(await images(), before);
});

test("消せない bucket があっても残りから消し、受け付けたことを返す。送り直すと消し終える", async (t) => {
  for (const [index, name] of NAMES.entries()) {
    const { remove, before, stored, rest, images, log } = await create(t);
    before[name] = failWith("R2 につながらない");
    assert.deepEqual(await remove(), [202, ""]);
    assert.deepEqual(stored(), [...rest(OTHER_ID), rest(ID)[index]!].sort());
    assert.deepEqual((await images())[0], [ID, "deleting"]);
    const label = ["公開用", "停止用", "検査前"][index];
    assert.deepEqual(log(), [["画像が残った", `${ID}: ${label}: Error: R2 につながらない`]]);

    delete before[name];
    assert.deepEqual(await remove(), [204, ""]);
    assert.deepEqual(stored(), rest(OTHER_ID));
    t.mock.restoreAll();
  }
});

test("削除を始めたか分からないときは、bucket から消さずに 500 を返す", async (t) => {
  const { remove, env, database, stored, rest, log } = await create(t);
  let count = 0;
  env.DATABASE = {
    prepare: (sql) => database.prepare(sql),
    // 1 回目は、ログインの確認
    async batch(statements) {
      if (++count === 2) throw new Error("D1 の応答がない");
      return database.batch(statements);
    },
  };
  assert.deepEqual(await remove(), [500, ""]);
  assert.deepEqual(stored(), rest(ID, OTHER_ID));
  assert.deepEqual(log(), [["削除を始めたか分からない", `${ID}: Error: D1 の応答がない`]]);
});

test("応答を待たずに接続が切れても、3 つの bucket から消し終えるまで続ける", async (t) => {
  const { remove, before, stored, rest } = await create(t);
  const [reached, resumed] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  before.IMAGES = async () => {
    reached.resolve();
    await resumed.promise;
  };
  const kept: Promise<unknown>[] = [];
  const response = remove({ waitUntil: (promise) => kept.push(promise) });
  // 公開用を消さずに終わったときに、待ち続けない
  await Promise.race([reached.promise, response]);
  assert.equal(kept.length, 1);
  assert.deepEqual(stored(), rest(ID, OTHER_ID));
  resumed.resolve();
  await kept[0];
  assert.deepEqual(stored(), rest(OTHER_ID));
  await response;
});
