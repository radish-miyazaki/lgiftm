// 一覧の要求を API の Worker に送り、応答を確かめる。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { hash } from "../../../build/dev/javascript/server/server/platform/secret.ts";
import { BROKEN_DATABASE, createEnv, ORIGIN, send } from "../api_env.ts";
import { backend, migrate } from "../backend.ts";

const COOKIE = "__Host-session=session-value";

const toId = (name: string) => name.padStart(26, "0");

type Row = { id: string; account?: number; state?: string; phrase?: string; publishedAt: number };

// 7 がログインしている
async function create(t: TestContext, rows: Row[]) {
  const { mock: log } = t.mock.method(console, "error", () => {});
  const database = await backend.connect();
  await migrate(database);
  const exec = (...statements: string[]) => database.batch(statements.map((sql) => database.prepare(sql)));
  await exec(
    "INSERT INTO accounts (id, is_allowed) VALUES (7, 1), (8, 1)",
    `INSERT INTO sessions (hash, account_id, expires_at) VALUES ('${await hash("session-value")}', 7, 4000000000)`,
    ...rows.map(
      ({ id, account = 7, state = "published", phrase = "lgtm", publishedAt }) =>
        `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
         VALUES ('${id}', ${account}, '${id}', '${phrase}', 1, '${state}', 0, ${publishedAt})`,
    ),
  );
  const env = createEnv(database);
  return {
    env,
    exec,
    log: () => log.calls.map((call) => call.arguments),
    async read(query = "", cookie = COOKIE) {
      const response = await send(new Request(`${ORIGIN}/api/images${query}`, { headers: { cookie } }), env);
      assert.equal(response.headers.get("cache-control"), "no-store");
      // ほかのサイトのスクリプトには読ませない
      assert.equal(response.headers.get("access-control-allow-origin"), null);
      return [response.status, await response.text()] as const;
    },
  };
}

test("招待を外されていても、本人の画像の URL、文言、日時と、停止中かを返す", async (t) => {
  const { read, exec, log } = await create(t, [
    { id: toId("1"), publishedAt: 101 },
    { id: toId("2"), publishedAt: 102, state: "stopped", phrase: "ship-it" },
    { id: toId("3"), publishedAt: 103, state: "deleting" },
    { id: toId("4"), publishedAt: 104, account: 8 },
  ]);
  await exec("UPDATE accounts SET is_allowed = 0 WHERE id = 7");
  const [status, body] = await read();
  assert.equal(status, 200);
  assert.deepEqual(JSON.parse(body), {
    images: [
      {
        id: toId("2"),
        url: `https://images.screen.example/i/${toId("2")}.gif`,
        phrase: "ship-it",
        published_at: 102,
        is_stopped: true,
      },
      {
        id: toId("1"),
        url: `https://images.screen.example/i/${toId("1")}.gif`,
        phrase: "lgtm",
        published_at: 101,
        is_stopped: false,
      },
    ],
    next: null,
  });
  assert.deepEqual(log(), []);
});

test("1 枚もなければ、空の一覧を返す", async (t) => {
  const { read } = await create(t, []);
  assert.deepEqual(await read(), [200, '{"images":[],"next":null}']);
});

test("next を after に渡すと、続きを返す", async (t) => {
  const ids = Array.from({ length: 25 }, (_, index) => toId(String(100 + index)));
  // 3 枚ずつ同じ日時にする
  const rows = ids.map((id, index) => ({ id, publishedAt: 1_800_000_000 + Math.floor(index / 3) }));
  const { read } = await create(t, rows);
  const pages: string[][] = [];
  let query = "";
  do {
    const [status, body] = await read(query);
    assert.equal(status, 200);
    const { images, next } = JSON.parse(body);
    pages.push(images.map(({ id }: { id: string }) => id));
    query = next === null ? "" : `?after=${next}`;
  } while (query !== "" && pages.length < 5);
  assert.deepEqual(pages, [ids.toReversed().slice(0, 10), ids.toReversed().slice(10, 20), ids.toReversed().slice(20)]);
});

test("形の違う after は、一覧を読まずに断る", async (t) => {
  const { read, env, log } = await create(t, [{ id: toId("1"), publishedAt: 101 }]);
  const sent: string[] = [];
  const { DATABASE: database } = env;
  env.DATABASE = {
    prepare(sql) {
      sent.push(sql);
      return database.prepare(sql);
    },
    batch: (statements) => database.batch(statements),
  };
  const id = toId("1");
  const numbers = ["", "x", "%2B102", "0102", "-1", "-0", "1e3", "102.0", "9".repeat(17), "9".repeat(400)];
  for (const after of ["", "1", id, "101.short", `101.${id}.`, ...numbers.map((number) => `${number}.${id}`)]) {
    assert.deepEqual(await read(`?after=${after}`), [400, ""], after);
  }
  const readsImages = () => sent.some((sql) => sql.includes("FROM images"));
  assert.ok(sent.length > 0 && !readsImages());
  for (const number of ["0", "102"]) assert.equal((await read(`?after=${number}.${id}`))[0], 200, number);
  assert.ok(readsImages());
  assert.deepEqual(log(), []);
});

test("path の終わりに「/」が付けば、一覧を返さない", async (t) => {
  const { env } = await create(t, []);
  const response = await send(new Request(`${ORIGIN}/api/images/`, { headers: { cookie: COOKIE } }), env);
  assert.equal(response.status, 404);
});

test("ログインしていなければ、画像を返さない", async (t) => {
  const { read, exec } = await create(t, [{ id: toId("1"), publishedAt: 101 }]);
  const refused = [401, '{"error":"not-logged-in"}'];
  assert.deepEqual(await read("", ""), refused);
  assert.deepEqual(await read("", "__Host-session=other"), refused);
  await exec("UPDATE sessions SET expires_at = 1");
  assert.deepEqual(await read(), refused);
});

test("一覧を読めなければ、空の一覧にせずに、理由をログに書いて 500 を返す", async (t) => {
  const { read, env, exec, log } = await create(t, [{ id: toId("1"), publishedAt: 101, phrase: "other" }]);
  assert.deepEqual(await read(), [500, ""]);
  assert.deepEqual(log(), [["一覧を読めない", `${toId("1")}: ID か文言の名前の形が違う`]]);

  await exec("UPDATE images SET phrase = 'lgtm'");
  assert.equal((await read())[0], 200);
  env.DATABASE = BROKEN_DATABASE;
  assert.deepEqual(await read(), [500, '{"error":"failed"}']);
});
