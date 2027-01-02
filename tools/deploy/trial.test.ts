// staging にも、ほかの外部にも接続しない。D1 の代わりに、migration を適用した SQLite を使う。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock, test } from "node:test";
import { write } from "../../client/src/client/gif/gif_writer.ts";
import { STAGING } from "../../hosts.ts";
import { CfError, createQuery, type Run } from "./cf.ts";
import { begin, clean, type Query, readBlocks } from "./trial-database.ts";
import { createTrial, GIF, type Options } from "./trial.ts";

const MIGRATIONS = join(import.meta.dirname, "../../server/migrations");
const NEW = "33333333-3333-4333-8333-333333333333";
const OLD = "11111111-1111-4111-8111-111111111111";
const KEY = "staging-secret-key";
const ID = "abcdefghijklmnopqrstuvwx01";
const WORKER = {
  mode: "staging",
  kind: "api",
  host: "staging.lgiftm.app",
  database: "8e0c2928-c313-4633-a3aa-872bf522f08f",
} as const;

// 発行できる人の行と、上限の設定を入れたデータベース
function createDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  for (const name of readdirSync(MIGRATIONS).sort()) sqlite.exec(readFileSync(join(MIGRATIONS, name), "utf8"));
  sqlite.exec(`
    INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 20, 10000);
    INSERT INTO accounts (id, is_allowed) VALUES (1, 1), (7, 1);
    INSERT INTO sessions (hash, account_id, expires_at) VALUES ('other', 7, 4000000000);
    INSERT INTO usage_daily (account_id, day, image_count) VALUES (1, '2027-01-02', 3), (7, '2027-01-02', 4);
  `);
  const query: Query = async (statements) =>
    statements.map(({ sql, params = [] }) => sqlite.prepare(sql).all(...params));
  const read = (sql: string) =>
    sqlite
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  const readAll = () =>
    ["accounts", "images", "sessions", "usage_daily", "usage_total", "settings"].map((table) =>
      read(`SELECT * FROM ${table}`),
    );
  const addImage = (id: string, account: number, state: string, changed: number) =>
    sqlite.exec(`INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
      VALUES ('${id}', ${account}, '${id}', 'lgtm', 1, '${state}', ${changed})`);
  return { sqlite, query, read, readAll, addImage };
}

// 要求ごとの、応答を待つ時間の上限
const timeouts = new WeakMap<AbortSignal, number>();
mock.method(AbortSignal, "timeout", (milliseconds: number) => {
  const { signal } = new AbortController();
  timeouts.set(signal, milliseconds);
  return signal;
});

type Kind = "version" | "publish" | "image" | "delete" | "gone";
// 「応答なし」は、時間の上限まで待たせてから失敗する
type Reply = Response | Error | "応答なし";

const refuse = (status: number, error: string) => Response.json({ error }, { status });
const gone = () => new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
const DEFAULTS: Record<Kind, () => Response> = {
  version: () => Response.json({ id: NEW, commit: "" }),
  publish: () => Response.json({ url: `https://img-staging.lgiftm.app/i/${ID}.gif` }),
  image: () => new Response(GIF),
  delete: () => new Response(null, { status: 204 }),
  gone,
};

// replies には、要求の種類ごとに、先に返す応答を並べる。なくなったら、成功の応答を返す
function create(
  replies: Partial<Record<Kind, Reply[]>> = {},
  { database = createDatabase(), query = database.query }: { database?: Database; query?: Query } = {},
) {
  const requests: { kind: Kind; url: string; init: RequestInit; headers: Headers; start: number; timeout: number }[] =
    [];
  const databases: string[] = [];
  const logs: string[] = [];
  const waits: number[] = [];
  let time = 0;
  let isDeleted = false;
  const options: Options = {
    key: KEY,
    createQuery: (id) => {
      databases.push(id);
      return query;
    },
    fetch: async (input, init = {}) => {
      const url = new URL(String(input));
      const kind =
        url.pathname === "/api/version"
          ? "version"
          : init.method === "POST"
            ? "publish"
            : init.method === "DELETE"
              ? "delete"
              : isDeleted
                ? "gone"
                : "image";
      assert.ok(init.signal);
      const timeout = timeouts.get(init.signal);
      assert.ok(timeout);
      requests.push({ kind, url: url.href, init, headers: new Headers(init.headers), start: time, timeout });
      const reply = replies[kind]?.shift() ?? DEFAULTS[kind]();
      if (reply === "応答なし") {
        time += timeout;
        throw new Error("x");
      }
      if (reply instanceof Error) throw reply;
      if (kind === "delete" && reply.status === 204) isDeleted = true;
      return reply;
    },
    wait: async (milliseconds) => {
      time += milliseconds;
      waits.push(milliseconds);
    },
    now: () => time,
    log: (message) => logs.push(message),
  };
  const trial = createTrial(WORKER, options);
  assert.ok(trial);
  return {
    ...{ trial, database, databases, requests, logs, waits },
    now: () => time,
    advance: (milliseconds: number) => (time += milliseconds),
    kinds: () => requests.map(({ kind }) => kind).filter((kind) => kind !== "version"),
    async run() {
      assert.equal(await trial.prepare(), "ready");
      return trial.run(NEW);
    },
  };
}
type Database = ReturnType<typeof createDatabase>;

test("発行し、同じ中身を読み、削除して、404 になるまでを確かめる", async () => {
  const { run, trial, requests, logs, database, databases } = create();
  assert.equal(await run(), "verified");
  assert.deepEqual(databases, ["8e0c2928-c313-4633-a3aa-872bf522f08f"]);
  assert.deepEqual(
    requests.map(({ init, url }) => `${init.method ?? "GET"} ${url.replace(/key=[^&]*/, "key=*")}`),
    [
      ...Array(4).fill("GET https://staging.lgiftm.app/api/version"),
      "POST https://staging.lgiftm.app/api/images?key=*&phrase=lgtm",
      `GET https://img-staging.lgiftm.app/i/${ID}.gif`,
      `DELETE https://staging.lgiftm.app/api/images/${ID}`,
      `GET https://img-staging.lgiftm.app/i/${ID}.gif`,
      "GET https://staging.lgiftm.app/api/version",
    ],
  );
  const [session] = database.read(
    "SELECT hash, expires_at - unixepoch() AS seconds FROM sessions WHERE account_id = -1",
  );
  assert.ok(Number(session?.["seconds"]) > 1790 && Number(session?.["seconds"]) <= 1800);
  for (const { kind, init, headers, timeout } of requests) {
    assert.equal(timeout, 60_000);
    assert.equal(headers.get("x-lgiftm-staging-key"), KEY);
    // ほかの URL に移ると、ヘッダーの値もそこに送られる
    assert.equal(init.redirect, "manual");
    const cookie = headers.get("cookie");
    if (kind !== "publish" && kind !== "delete") {
      assert.equal(cookie, null);
      continue;
    }
    const [, value] = /^__Host-session=([\w-]{43})$/.exec(cookie ?? "") ?? [];
    assert.ok(value);
    assert.equal(createHash("sha256").update(value).digest("base64url"), session?.["hash"]);
    assert.equal(headers.get("origin"), "https://staging.lgiftm.app");
    assert.equal(headers.get("content-type"), kind === "publish" ? "image/gif" : "application/json");
  }
  assert.deepEqual(requests.find(({ kind }) => kind === "publish")?.init.body, GIF);
  assert.deepEqual(logs, ["発行した", "発行した画像を読んだ", "削除して、404 になった"]);

  assert.equal(await trial.clean(), true);
  assert.deepEqual(database.read("SELECT * FROM sessions WHERE account_id = -1"), []);
});

test("発行する GIF は、画面の書き出しの関数が作るものと同じ", () => {
  const fill = (color: number) =>
    Uint8ClampedArray.from({ length: 16 * 16 * 4 }, (_, index) => (index % 4 === 3 ? 255 : color));
  const pictures = [0, 255].map((color) => ({ pixels: fill(color), delay: 50 }));
  const written = Buffer.concat([...write({ width: 16, height: 16, colors: 64 }, pictures)]);
  assert.ok(written.equals(GIF));
});

test("本番と画像の Worker では試さず、送り先が staging でないか、合言葉がなければ、何も送らずに失敗にする", () => {
  const fail = () => assert.fail();
  const options = { key: KEY, createQuery: fail, fetch: fail, wait: fail, now: fail, log: fail };
  for (const change of [{ mode: "production" }, { kind: "image" }] as const) {
    assert.equal(createTrial({ ...WORKER, ...change }, { ...options, key: undefined }), undefined);
  }
  assert.throws(() => createTrial(WORKER, { ...options, key: undefined }), /開くための値がない/);
  for (const change of [{ database: OLD }, { database: undefined }, { host: "lgiftm.app" }]) {
    assert.throws(() => createTrial({ ...WORKER, ...change }, options), /staging ではない/);
  }
  assert.deepEqual(STAGING, { screen: "staging.lgiftm.app", image: "img-staging.lgiftm.app" });
});

test("新しいバージョンが 4 回続けて応答するまで、発行しない", async () => {
  const old = () => Response.json({ id: OLD });
  const fresh = DEFAULTS.version;
  const mixed = [old(), fresh(), fresh(), fresh(), old(), new Response(null, { status: 503 }), new Error("x")];
  const { run, requests, waits } = create({ version: mixed });
  assert.equal(await run(), "verified");
  assert.equal(
    requests.findIndex(({ kind }) => kind === "publish"),
    11,
  );
  assert.deepEqual(waits, Array(10).fill(5_000));

  const stuck = create({ version: Array.from({ length: 200 }, old) });
  assert.equal(await stuck.run(), "failed");
  assert.deepEqual(stuck.kinds(), []);
  assert.deepEqual(stuck.logs, [
    "発行の確認に失敗した: バージョンの切り替えが、時間内に終わらない（前のバージョンが応答した）",
  ]);
  assert.ok(stuck.waits.reduce((sum, wait) => sum + wait, 0) <= 360_000);
});

test("最後に違うバージョンが応答したら、失敗ではなく、確かめられないことを返す", async () => {
  const replies = (last: Reply) => [...Array.from({ length: 4 }, DEFAULTS.version), new Error("x"), last];
  const mixed = create({ version: replies(Response.json({ id: OLD })) });
  assert.equal(await mixed.run(), "unverified");
  assert.deepEqual(mixed.kinds(), ["publish", "image", "delete", "gone"]);
  assert.equal(mixed.logs.at(-1), "最後に違うバージョンが応答したので、新しいバージョンを確かめたことにならない");
  // 応答を読めないだけなら、やり直す
  const late = create({ version: replies(new Response(null, { status: 503 })) });
  assert.equal(await late.run(), "verified");
  assert.deepEqual(late.waits.slice(-2), [5_000, 5_000]);
});

test("どの段階で応答がなくなっても、始めてから 6 分を過ぎて待たない", async () => {
  const silent = (length: number): Reply[] => Array(length).fill("応答なし");
  const cases: [Partial<Record<Kind, Reply[]>>, string][] = [
    [{ version: silent(100) }, "バージョンの切り替え"],
    [{ publish: silent(100) }, "発行"],
    [{ image: silent(100) }, "画像の表示"],
    [{ delete: silent(100) }, "削除"],
    [{ gone: silent(100) }, "削除の後の表示"],
    [{ version: [...Array.from({ length: 4 }, DEFAULTS.version), ...silent(100)] }, "バージョンの確認"],
    [
      { version: silent(1), publish: silent(1), image: silent(1), delete: silent(1), gone: silent(100) },
      "削除の後の表示",
    ],
  ];
  for (const [replies, name] of cases) {
    const { run, requests, logs, now } = create(replies);
    assert.equal(await run(), "failed", name);
    assert.equal(logs.at(-1), `発行の確認に失敗した: ${name}が、時間内に終わらない（応答が届かない）`);
    assert.ok(now() > 300_000 && now() <= 360_000, `${name}: ${now()}`);
    for (const { start, timeout } of requests) assert.ok(start + timeout <= 360_000 && timeout <= 60_000);
  }

  // D1 を読む間に 6 分を過ぎたら、読み直さない
  const database = createDatabase();
  let count = 0;
  const slow: Query = async (statements) => {
    if (++count <= 2) return database.query(statements);
    blocked.advance(120_000);
    throw new Error("x");
  };
  const blocked = create({ publish: [...silent(3), refuse(503, "stopped")] }, { database, query: slow });
  assert.equal(await blocked.run(), "failed");
  assert.equal(count, 3);
  assert.ok(blocked.now() > 360_000 && blocked.now() <= 480_000, String(blocked.now()));
});

test("一時的なことのある失敗では、同じ番号で発行し直す", async () => {
  const replies = [
    new Error("x"),
    refuse(409, "running"),
    refuse(500, "failed"),
    new Response("<html>", { status: 429 }),
    new Response(null, { status: 502 }),
    new Response(null, { status: 503 }),
    new Response(null, { status: 504 }),
    new Response(null, { status: 522 }),
  ];
  const { run, requests, waits } = create({ publish: replies });
  assert.equal(await run(), "verified");
  const urls = requests.filter(({ kind }) => kind === "publish").map(({ url }) => url);
  assert.equal(urls.length, 9);
  assert.equal(new Set(urls).size, 1);
  assert.deepEqual(waits.slice(3), [...Array(4).fill(25_000), ...Array(4).fill(5_000)]);

  // 止まった実行は、3 分たつと引き継げる
  const taken = create({ publish: Array.from({ length: 8 }, () => refuse(409, "running")) });
  assert.equal(await taken.run(), "verified");
  const starts = taken.requests.filter(({ kind }) => kind === "publish").map(({ start }) => start);
  assert.ok(starts.at(-1)! - starts[0]! > 180_000);

  const stuck = create({ publish: Array.from({ length: 100 }, () => refuse(409, "running")) });
  assert.equal(await stuck.run(), "failed");
  assert.match(stuck.logs.at(-1)!, /発行が、時間内に終わらない（発行中）$/);
  assert.ok(stuck.waits.reduce((sum, wait) => sum + wait, 0) <= 360_000);
});

test("発行をやり直しても変わらない失敗は、1 回で失敗にする", async () => {
  for (const [reply, reason] of [
    [refuse(400, "invalid-request"), "発行できない（HTTP 400、invalid-request）"],
    [refuse(401, "not-logged-in"), "発行できない（HTTP 401、not-logged-in）"],
    [new Response("<html>", { status: 403 }), "発行できない（HTTP 403）"],
    [refuse(409, "key-used"), "発行できない（HTTP 409、key-used）"],
    [refuse(413, "too-large"), "発行できない（HTTP 413、too-large）"],
    [refuse(422, "invalid-gif"), "発行できない（HTTP 422、invalid-gif）"],
    // 知らない名前は出さない
    [refuse(418, KEY), "発行できない（HTTP 418）"],
    [new Response(null, { status: 302, headers: { location: "https://other.example/" } }), "発行できない（HTTP 302）"],
  ] as const) {
    const { run, kinds, logs } = create({ publish: [reply] });
    assert.equal(await run(), "failed");
    assert.deepEqual(kinds(), ["publish"]);
    assert.deepEqual(logs, [`発行の確認に失敗した: ${reason}`]);
  }
});

test("発行が何度か失敗した後に番号を断られたら、断られる前の失敗もログに出す", async () => {
  const failed = Array.from({ length: 3 }, () => refuse(500, "failed"));
  const { run, logs } = create({ publish: [...failed, refuse(409, "running"), refuse(409, "key-used")] });
  assert.equal(await run(), "failed");
  assert.deepEqual(logs, ["発行の確認に失敗した: 発行できない（HTTP 409、key-used。直前は HTTP 500）"]);
});

test("応答の URL が、staging の画像の URL の形でなければ、読まない", async () => {
  for (const url of [
    `https://other.example/i/${ID}.gif`,
    `https://img-staging.lgiftm.app.other.example/i/${ID}.gif`,
    `https://img-staging.lgiftm.app@other.example/i/${ID}.gif`,
    `https://img-stagingxlgiftm.app/i/${ID}.gif`,
    `https://img.lgiftm.app/i/${ID}.gif`,
    `https://img-staging.lgiftm.app/a/${ID}.gif`,
    `http://img-staging.lgiftm.app/i/${ID}.gif`,
    `https://img-staging.lgiftm.app:8443/i/${ID}.gif`,
    `https://img-staging.lgiftm.app/i/${ID}.gif?a=1`,
    `https://img-staging.lgiftm.app/i/${ID}.gif\n`,
    `https://img-staging.lgiftm.app/i/${ID.toUpperCase()}.gif`,
    `https://img-staging.lgiftm.app/i/${ID}0.gif`,
    `https://img-staging.lgiftm.app/i/../${ID}.gif`,
    undefined,
  ]) {
    const { run, kinds, logs } = create({ publish: [Response.json({ url })] });
    assert.equal(await run(), "failed", url);
    assert.deepEqual(kinds(), ["publish"], url);
    assert.deepEqual(logs, ["発行の確認に失敗した: 発行の応答に、staging の画像の URL がない"]);
  }
});

const BLOCKED = [
  ["stopped", 503, "UPDATE settings SET is_stopped = 1"],
  ["stopped", 503, "UPDATE settings SET stopped_until = unixepoch() + 100"],
  ["stopped", 503, "DELETE FROM settings"],
  ["total-limit-reached", 503, "UPDATE usage_total SET bytes = 9900"],
  ["daily-limit-reached", 429, "UPDATE settings SET daily_image_limit = 0"],
  ["not-allowed", 403, "INSERT INTO accounts (id, is_allowed) VALUES (-1, 0) ON CONFLICT DO UPDATE SET is_allowed = 0"],
] as const;

test("いまの設定で発行が断られるなら、前回の残りだけを片付けて、確かめられないことを返す", async () => {
  for (const [name, , sql] of BLOCKED) {
    const { trial, database, requests, logs } = create();
    database.sqlite.exec(sql);
    const before = database.readAll();
    assert.equal(await trial.prepare(), "unverified", sql);
    // 残りがなければ、どの行も変わらない
    assert.deepEqual(database.readAll(), before, sql);
    assert.deepEqual(requests, []);
    assert.deepEqual(logs, [`いまの設定では発行が断られるので、確かめられない（${name}）`]);

    const rest = create();
    assert.equal(await rest.trial.prepare(), "ready");
    rest.database.addImage("rest", -1, "published", 5);
    rest.database.sqlite.exec(sql);
    assert.equal(await rest.trial.prepare(), "unverified", sql);
    assert.deepEqual(rest.database.read("SELECT state FROM images"), [{ state: "deleting" }]);
    assert.deepEqual(rest.database.read("SELECT * FROM sessions WHERE account_id = -1"), []);
  }
  // 発行する GIF の分が、ちょうど残っていれば試す
  const { trial, database } = create();
  database.sqlite.exec(`UPDATE usage_total SET bytes = ${10_000 - GIF.length}`);
  assert.equal(await trial.prepare(), "ready");
});

test("準備の後に発行を断られたら、同じ理由が D1 にあれば確かめられないことを返し、なければ 1 回だけ送り直す", async () => {
  for (const [name, status, sql] of BLOCKED) {
    const stopped = create({ publish: [refuse(status, name)] });
    assert.equal(await stopped.trial.prepare(), "ready");
    stopped.database.sqlite.exec(sql);
    assert.equal(await stopped.trial.run(NEW), "unverified", sql);
    assert.deepEqual(stopped.kinds(), ["publish"]);
    assert.deepEqual(stopped.logs, [`いまの設定では発行が断られるので、確かめられない（${name}）`]);

    const wrong = create({ publish: [refuse(status, name), refuse(status, name)] });
    assert.equal(await wrong.run(), "failed", sql);
    assert.deepEqual(wrong.kinds(), ["publish", "publish"]);
    const reason = `HTTP ${status}、${name}`;
    assert.deepEqual(wrong.logs, [`発行の確認に失敗した: 発行できない（${reason}。直前は ${reason}）`]);

    // 断られた後、D1 を読むまでに、断る理由がなくなったとき
    const passing = create({ publish: [refuse(status, name)] });
    assert.equal(await passing.run(), "verified", sql);
    const urls = passing.requests.filter(({ kind }) => kind === "publish").map(({ url }) => url);
    assert.deepEqual([urls.length, new Set(urls).size, passing.waits.at(-1)], [2, 1, 5_000]);
  }
  // 断られる前の失敗も出す
  const failed = create({ publish: [refuse(500, "failed"), refuse(503, "stopped")] });
  assert.equal(await failed.trial.prepare(), "ready");
  failed.database.sqlite.exec("UPDATE settings SET is_stopped = 1");
  assert.equal(await failed.trial.run(NEW), "unverified");
  assert.deepEqual(failed.logs, ["いまの設定では発行が断られるので、確かめられない（stopped。直前は HTTP 500）"]);
  // 別の理由で断られたとき
  const other = create({ publish: [refuse(503, "stopped"), refuse(503, "stopped")] });
  assert.equal(await other.trial.prepare(), "ready");
  other.database.sqlite.exec("UPDATE usage_total SET bytes = 9900");
  assert.equal(await other.trial.run(NEW), "failed");
});

test("表示、削除、404 のどれかが違えば失敗にする", async () => {
  const again = (status = 503) => new Response(null, { status });
  for (const [replies, kinds, reason] of [
    [{ image: [gone()] }, ["publish", "image"], "発行した画像を読めない（HTTP 404）"],
    [{ image: [new Response("別の画像")] }, ["publish", "image"], "発行した画像の中身が、送った GIF と違う"],
    // 長さは同じで、最後の 1 バイトだけが違う
    [{ image: [new Response(GIF.with(-1, 0))] }, ["publish", "image"], "発行した画像の中身が、送った GIF と違う"],
    [{ delete: [gone()] }, ["publish", "image", "delete"], "削除できない（HTTP 404）"],
    [{ delete: [refuse(401, "not-logged-in")] }, ["publish", "image", "delete"], "削除できない（HTTP 401）"],
    [
      { gone: [new Response(GIF)] },
      ["publish", "image", "delete", "gone"],
      "削除した画像が 404 にならない（HTTP 200）",
    ],
    [
      { gone: [new Response(null, { status: 404 })] },
      ["publish", "image", "delete", "gone"],
      "404 の応答に no-store がない",
    ],
  ] as const) {
    const {
      run,
      kinds: actual,
      logs,
    } = create(Object.fromEntries(Object.entries(replies).map(([k, v]) => [k, [...v]])));
    assert.equal(await run(), "failed", reason);
    assert.deepEqual(actual(), kinds);
    assert.equal(logs.at(-1), `発行の確認に失敗した: ${reason}`);
  }
  const { run, kinds } = create({
    image: [again(), again(522), new Error("x")],
    delete: [new Response(null, { status: 202 }), new Response(null, { status: 500 }), new Error("x")],
    gone: [again()],
  });
  assert.equal(await run(), "verified");
  assert.deepEqual(kinds(), [
    ...["publish", "image", "image", "image", "image"],
    ...["delete", "delete", "delete", "delete", "gone", "gone"],
  ]);
});

test("例外と応答に秘密の値が入っていても、ログに出さない", async () => {
  const secret = new Error(`Headers.append: "${KEY}" is an invalid header value`);
  const many = () => Array.from({ length: 100 }, () => secret);
  for (const replies of [
    { version: many() },
    { publish: many() },
    { image: many() },
    { delete: many() },
    { publish: [new Response(KEY, { status: 403 })] },
    { publish: [refuse(503, KEY), refuse(403, KEY)] },
    { publish: [refuse(503, "stopped"), refuse(403, KEY)] },
    { publish: [Response.json({ url: `https://other.example/${KEY}` })] },
    { image: [new Response(KEY)] },
  ]) {
    const { run, logs } = create(replies);
    assert.equal(await run(), "failed");
    assert.doesNotMatch(logs.join("\n"), /secret/);
  }

  const broken: Query = async () => {
    throw secret;
  };
  const { trial, logs, waits } = create({}, { query: broken });
  assert.deepEqual([await trial.prepare(), await trial.run(NEW), await trial.clean()], ["failed", "failed", false]);
  assert.deepEqual(logs, [
    "発行を試す準備に失敗した: D1 を読み書きできない",
    "発行の確認に失敗した: 準備をしていない",
    "発行を試した後の片付けに失敗した: D1 を読み書きできない",
  ]);
  assert.deepEqual(waits, Array(4).fill(2_000));

  // cf の失敗は、番号だけを出す
  const stderr = JSON.stringify({ error: { status: 500, errors: [{ code: 7500, message: KEY }] } });
  const refused = create({}, { query: createQuery(async () => ({ code: 1, stdout: KEY, stderr, uploaded: "" }))(OLD) });
  assert.deepEqual([await refused.trial.prepare(), await refused.trial.clean()], ["failed", false]);
  assert.deepEqual(refused.logs, [
    "発行を試す準備に失敗した: D1 の読み書きに失敗した（500、7500）",
    "発行を試した後の片付けに失敗した: D1 の読み書きに失敗した（500、7500）",
  ]);

  // 時計の例外のような、どこで起きるか分からない失敗
  const database = createDatabase();
  const odd = createTrial(WORKER, {
    ...{ key: KEY, createQuery: () => database.query, fetch: () => assert.fail(), wait: () => assert.fail() },
    now: () => {
      throw secret;
    },
    log: (message) => logs.push(message),
  });
  assert.deepEqual([await odd?.prepare(), await odd?.run(NEW)], ["ready", "failed"]);
  assert.equal(logs.at(-1), "発行の確認に失敗した: 予想していない失敗");
});

test("D1 の行がないか、形が違えば、準備を失敗にする", async () => {
  const good = [[{ "not-allowed": 0, stopped: 0, "total-limit-reached": 0, "daily-limit-reached": 0 }]];
  const created = [[], [], [], [], [{ account_id: -1 }]];
  const accepted = create({}, { query: async (statements) => (statements.length === 1 ? good : created) });
  assert.equal(await accepted.trial.prepare(), "ready");
  for (const results of [
    // 発行できるかを読んだ結果
    [[], created],
    [[[{}]], created],
    [[[{ ...good[0]?.[0], stopped: null }]], created],
    [[[{ ...good[0]?.[0], stopped: "0" }]], created],
    // セッションを作った結果
    [good, []],
    [good, [[], [], [], [], []]],
    [good, [[], [], [], [], [{}]]],
    [good, [[], [], [], [], [{ account_id: 7 }]]],
  ]) {
    const query: Query = async (statements) => results[statements.length === 1 ? 0 : 1] ?? [];
    const { trial, logs } = create({}, { query });
    assert.equal(await trial.prepare(), "failed", JSON.stringify(results));
    assert.deepEqual(logs, ["発行を試す準備に失敗した: D1 を読み書きできない"]);
  }
});

test("D1 の書き込みが成功して、応答だけが失われても、準備をやり直せる", async () => {
  const database = createDatabase();
  let count = 0;
  const query: Query = async (statements) => {
    const rows = await database.query(statements);
    if (++count === 2) throw new Error("x");
    return rows;
  };
  const { run } = create({}, { database, query });
  assert.equal(await run(), "verified");
  assert.equal(count, 3);
  assert.equal(database.read("SELECT * FROM sessions WHERE account_id = -1").length, 1);
});

test("片付けは、試すアカウントの画像を削除中にし、セッションと枚数を消す。ほかのアカウントは変えない", async () => {
  const { sqlite, query, read, addImage } = createDatabase();
  const states = ["preparing", "published", "stopping", "stopped", "resuming", "deleting"];
  for (const [index, state] of states.entries()) {
    addImage(`other${index}`, 7, state, 5);
    addImage(`first${index}`, 1, state, 5);
  }
  const readOthers = () => [
    ...["images", "sessions", "usage_daily"].map((table) => read(`SELECT * FROM ${table} WHERE account_id <> -1`)),
    ...["accounts WHERE id <> -1", "usage_total", "settings", "health"].map((rest) => read(`SELECT * FROM ${rest}`)),
  ];
  const before = readOthers();
  // 比べる行が、どの表にもある
  for (const rows of before) assert.notEqual(rows.length, 0);

  await begin(query, "-hash");
  assert.deepEqual(readOthers(), before);
  for (const [index, state] of states.entries()) addImage(`own${index}`, -1, state, 5);
  sqlite.exec(
    "INSERT INTO usage_daily (account_id, day, image_count) VALUES (-1, '2027-01-01', 20), (-1, '2027-01-02', 9)",
  );
  await clean(query);
  const own = read(`SELECT id, state, state_changed_at = 5 AS is_old,
    state_changed_at BETWEEN unixepoch() - 10 AND unixepoch() AS is_now
    FROM images WHERE account_id = -1 ORDER BY id`);
  assert.deepEqual(
    own,
    states.map((state, index) => {
      const isOld = state === "deleting";
      return { id: `own${index}`, state: "deleting", is_old: Number(isOld), is_now: Number(!isOld) };
    }),
  );
  assert.deepEqual(read("SELECT * FROM sessions WHERE account_id = -1"), []);
  assert.deepEqual(read("SELECT * FROM usage_daily WHERE account_id = -1"), []);
  assert.deepEqual(read("SELECT * FROM accounts WHERE id = -1"), [{ id: -1, is_allowed: 1 }]);
  assert.deepEqual(readOthers(), before);

  // 短い間隔で続けて片付けても、消せるようになる時刻を延ばさない
  sqlite.exec("UPDATE images SET state_changed_at = 6 WHERE account_id = -1");
  await clean(query);
  assert.deepEqual(read("SELECT DISTINCT state_changed_at FROM images WHERE account_id = -1"), [
    { state_changed_at: 6 },
  ]);
});

test("準備は、前回の残りを片付けてからセッションを作り、許可を外した行は戻さない", async () => {
  const { sqlite, query, read, addImage } = createDatabase();
  await begin(query, "first");
  addImage("rest", -1, "published", 5);
  await begin(query, "-second_hash");
  assert.deepEqual(read("SELECT hash FROM sessions WHERE account_id = -1"), [{ hash: "-second_hash" }]);
  assert.deepEqual(read("SELECT state FROM images WHERE id = 'rest'"), [{ state: "deleting" }]);
  assert.deepEqual(await readBlocks(query, 1), []);

  sqlite.exec("UPDATE accounts SET is_allowed = 0 WHERE id = -1");
  await begin(query, "third");
  assert.deepEqual(read("SELECT is_allowed FROM accounts WHERE id = -1"), [{ is_allowed: 0 }]);
  assert.deepEqual(await readBlocks(query, 1), ["not-allowed"]);
});

test("D1 の文と値を JSON で渡し、文ごとの行を読み取る", async () => {
  const calls: string[][] = [];
  const reply = (value: unknown, code = 0): Run => {
    return async (args) => {
      calls.push(args);
      return { code, stdout: JSON.stringify(value) ?? "", stderr: "", uploaded: "" };
    };
  };
  const statements = [{ sql: "SELECT ?1", params: ["-hash"] }, { sql: "SELECT 1" }];
  const table = (columns: unknown, rows: unknown) => ({ results: { columns, rows }, success: true, meta: {} });
  const empty = table([], []);
  const send = (value: unknown, code = 0) => createQuery(reply(value, code))(OLD)(statements);
  const values = [
    [1, null],
    ["x", 2],
  ];
  assert.deepEqual(await send([table(["a", "b"], values), empty]), [
    [
      { a: 1, b: null },
      { a: "x", b: 2 },
    ],
    [],
  ]);
  assert.deepEqual(calls, [["d1", "raw", OLD, "--batch", JSON.stringify(statements)]]);

  for (const value of [undefined, {}, [], [empty], [empty, empty, empty]]) {
    await assert.rejects(send(value), new CfError("cf の応答に、D1 の結果がそろっていない"));
  }
  for (const value of [{ ...empty, success: false }, { results: empty.results }, null]) {
    await assert.rejects(send([empty, value]), /成功していない/);
  }
  for (const value of [{ success: true }, table(null, []), table(["a"], null), { ...empty, results: [{ a: 1 }] }]) {
    await assert.rejects(send([empty, value]), /列と行がない/);
  }
  for (const rows of [[[1, 2]], [[]], [{ a: 1 }], [null]]) {
    await assert.rejects(send([empty, table(["a"], rows)]), /行と列の数が違う/);
  }
  await assert.rejects(send([empty, empty], 1), /D1 の読み書きに失敗した（番号なし）/);
});
