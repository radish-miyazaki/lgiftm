// cf build の結果を、Miniflare で動かす。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { STAGING } from "../../../hosts.ts";
import { hash } from "../../build/dev/javascript/server/server/platform/secret.ts";
import { migrate } from "../server/backend.ts";
import { start } from "../server/build_output.ts";
import { holdStatements } from "../server/held_statements.ts";
import { GIF, LARGE_GIF } from "../server/image/bucket.ts";

const miniflare = start();
after(() => miniflare.dispose());

const get = (path: string) => miniflare.dispatchFetch(`https://example.com${path}`);

test("/api/ の下は、Worker が返す", async () => {
  const version = await get("/api/version");
  assert.equal(version.status, 200);
  assert.deepEqual(Object.keys(Object(await version.json())), ["id", "commit"]);

  const missing = await get("/api/none");
  assert.deepEqual([missing.status, await missing.text()], [404, ""]);
});

test("ログインを始めると、GitHub の URL と、10 分で切れる Cookie を返す", async () => {
  const response = await miniflare.dispatchFetch("https://example.com/api/auth/login", {
    method: "POST",
    headers: { origin: `https://${STAGING.screen}`, "content-type": "application/json" },
  });
  assert.equal(response.status, 200);
  const url = new URL(Object(await response.json()).url);
  assert.equal(url.pathname, "/login/oauth/authorize");
  assert.equal(url.searchParams.get("redirect_uri"), `https://${STAGING.screen}/api/auth/callback`);
  // SHA-256 のハッシュを base64url で書いた長さ
  assert.match(url.searchParams.get("code_challenge") ?? "", /^[\w-]{43}$/);
  assert.match(response.headers.get("set-cookie") ?? "", /^__Host-login=[\w-]{43}\.[\w-]{43}; Path=\/; Max-Age=600;/);
});

test("ログインしていないことを、D1 を読まずに返す", async () => {
  const response = await get("/api/auth/session");
  assert.deepEqual([response.status, await response.json()], [200, { is_logged_in: false }]);
});

test("GIF を発行し、公開用の bucket に置いた画像の URL を返す。一覧にも同じ URL が出る", async () => {
  const bindings = await miniflare.getBindings<{ DATABASE: D1Database; UPLOADS: R2Bucket; IMAGES: R2Bucket }>();
  const { UPLOADS: uploads, IMAGES: images } = bindings;
  const database = holdStatements(bindings.DATABASE);
  await migrate(database);
  await database.batch(
    [
      "INSERT INTO accounts (id, is_allowed) VALUES (7, 1)",
      `INSERT INTO sessions (hash, account_id, expires_at) VALUES ('${await hash("session-value")}', 7, 4000000000)`,
      "INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 2, 2000000)",
    ].map((sql) => database.prepare(sql)),
  );
  const publish = async (key: string, gif: Uint8Array<ArrayBuffer>) => {
    const query = `key=${key}&phrase=ship-it`;
    const response = await miniflare.dispatchFetch(`https://example.com/api/images?${query}`, {
      method: "POST",
      headers: {
        origin: `https://${STAGING.screen}`,
        "content-type": "image/gif",
        cookie: "__Host-session=session-value",
      },
      body: gif,
    });
    const text = await response.text();
    assert.equal(response.status, 200, text);
    return new URL(Object(JSON.parse(text)).url);
  };

  const sent = [
    ["0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d", GIF],
    ["1f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d", LARGE_GIF],
  ] as const;
  const urls: URL[] = [];
  for (const [key, gif] of sent) {
    const url = await publish(key, gif);
    urls.push(url);
    assert.equal(url.origin, `https://${STAGING.image}`);
    const image = await images.get(url.pathname.slice(1));
    assert.ok(image);
    assert.ok(Buffer.from(await image.arrayBuffer()).equals(gif));
    assert.deepEqual((await uploads.list()).objects, []);
  }
  // 1 日の上限の 2 枚を使ったが、同じ番号で送り直した分は数えない
  for (const [index, [key, gif]] of sent.entries()) assert.deepEqual(await publish(key, gif), urls[index]);

  const list = await miniflare.dispatchFetch("https://example.com/api/images", {
    headers: { cookie: "__Host-session=session-value" },
  });
  const { images: listed, next } = Object(await list.json());
  assert.deepEqual([list.status, next], [200, null]);
  // 同じ秒に発行すると、順番は ID で決まる
  assert.deepEqual(listed.map(({ url }: { url: string }) => url).sort(), urls.map(String).sort());
});

// 画像の入ることのある、全部の bucket と D1
const connect = () =>
  miniflare.getBindings<Record<"IMAGES" | "STOPPED" | "UPLOADS", R2Bucket> & { DATABASE: D1Database }>();

type Buckets = Awaited<ReturnType<typeof connect>>;

const readKeys = ({ IMAGES, STOPPED, UPLOADS }: Buckets) =>
  Promise.all([IMAGES, STOPPED, UPLOADS].map(async (bucket) => (await bucket.list()).objects.map(({ key }) => key)));

async function putEverywhere({ IMAGES, STOPPED, UPLOADS }: Buckets, id: string) {
  await Promise.all([IMAGES, STOPPED].map((bucket) => bucket.put(`i/${id}.gif`, GIF)));
  await UPLOADS.put(`upload/${id}.gif`, GIF);
}

test("画像を削除すると、本物の binding の先の、3 つの bucket から消える", async () => {
  const bindings = await connect();
  const [deleted, kept] = (await bindings.IMAGES.list()).objects.map(({ key }) => key.slice(2, -4));
  assert.ok(deleted && kept);
  await putEverywhere(bindings, deleted);
  const remove = (id: string, cookie: string) =>
    miniflare.dispatchFetch(`https://example.com/api/images/${id}`, {
      method: "DELETE",
      headers: { origin: `https://${STAGING.screen}`, "content-type": "application/json", cookie },
    });
  assert.equal((await remove(deleted, "")).status, 401);
  assert.equal((await remove("z".repeat(26), "__Host-session=session-value")).status, 404);
  assert.deepEqual(
    (await readKeys(bindings)).map((keys) => keys.length),
    [2, 1, 1],
  );
  const response = await remove(deleted, "__Host-session=session-value");
  assert.deepEqual([response.status, await response.text()], [204, ""]);
  assert.deepEqual(await readKeys(bindings), [[`i/${kept}.gif`], [], []]);
});

test("1 時間ごとの片付けが、削除中の画像と、発行の途中で止まった画像を、本物の binding の先から消す", async () => {
  const bindings = await connect();
  const { DATABASE: database } = bindings;
  const worker = await miniflare.getWorker();
  const clean = () => worker.scheduled({ scheduledTime: new Date(), cron: "0 * * * *" });

  // 前のテストで削除した画像が、1 時間たっても 3 つの bucket に残っていたことにする
  const { results } = await database
    .prepare("SELECT id, state FROM images ORDER BY state")
    .all<{ id: string; state: string }>();
  assert.deepEqual(
    results.map(({ state }) => state),
    ["deleting", "published"],
  );
  const [deleted, kept] = results.map(({ id }) => id);
  assert.ok(deleted && kept);
  await database.prepare("UPDATE images SET state_changed_at = unixepoch() - 3600 WHERE id = ?1").bind(deleted).run();
  await putEverywhere(bindings, deleted);
  // 2 つの組に分かれる枚数にする
  const others = ["w", "x", "y"].map((letter) => letter.repeat(26));
  const abandoned = "v".repeat(26);
  await holdStatements(database).batch(
    [
      ...[...others.map((id) => [id, "deleting"]), [abandoned, "preparing"]].map(
        ([id, state]) =>
          `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
           VALUES ('${id}', 7, '${id}', 'lgtm', 1, '${state}', 0)`,
      ),
      "UPDATE usage_total SET image_count = image_count + 4, bytes = bytes + 4",
    ].map((sql) => database.prepare(sql)),
  );
  for (const id of [...others, abandoned]) await putEverywhere(bindings, id);

  // 最初の回は、日時を書くだけ
  assert.equal((await clean()).outcome, "ok");
  assert.deepEqual(
    (await readKeys(bindings)).map((keys) => keys.length),
    [6, 6, 5],
  );
  const readStates = async () => {
    const { results } = await database
      .prepare("SELECT id, state FROM images ORDER BY state")
      .all<{ id: string; state: string }>();
    return results.map(({ id, state }) => [id, state]);
  };
  // 途中で止まった画像は、削除中にするだけで、1 時間たった後の回に消す
  assert.equal((await clean()).outcome, "ok");
  assert.deepEqual(await readStates(), [
    [abandoned, "deleting"],
    [kept, "published"],
  ]);
  assert.deepEqual(
    (await readKeys(bindings)).map((keys) => keys.filter((key) => key.includes(abandoned)).length),
    [1, 1, 1],
  );
  await database.prepare("UPDATE images SET state_changed_at = unixepoch() - 3600 WHERE id = ?1").bind(abandoned).run();
  assert.equal((await clean()).outcome, "ok");
  assert.deepEqual(await readStates(), [[kept, "published"]]);
  assert.deepEqual(await readKeys(bindings), [[`i/${kept}.gif`], ["last-run.txt"], []]);

  // D1 が過去に戻ると、失敗として記録される
  await database.prepare("UPDATE health SET last_run_at = 1").run();
  assert.equal((await clean()).outcome, "exception");
});

test("ほかのパスは、画面の HTML とヘッダーを返す", async () => {
  for (const path of ["/", "/none"]) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    assert.match(await response.text(), /<div id="app">/, path);
    assert.equal(
      response.headers.get("content-security-policy"),
      "default-src 'none'; img-src https://img-staging.lgiftm.app; script-src 'self'; style-src 'self'; connect-src 'self'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      path,
    );
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
  }
});
