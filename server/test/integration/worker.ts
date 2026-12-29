// cf build の結果を、Miniflare で動かす。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { STAGING } from "../../../hosts.ts";
import { hash } from "../../build/dev/javascript/server/server/platform/secret.ts";
import { migrate } from "../server/backend.ts";
import { start } from "../server/build_output.ts";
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

test("GIF を発行し、公開用の bucket に置いた画像の URL を返す", async () => {
  const bindings = await miniflare.getBindings<{ DATABASE: D1Database; UPLOADS: R2Bucket; IMAGES: R2Bucket }>();
  const { DATABASE: database, UPLOADS: uploads, IMAGES: images } = bindings;
  await migrate(database);
  await database.batch(
    [
      "INSERT INTO accounts (id, is_allowed) VALUES (7, 1)",
      `INSERT INTO sessions (hash, account_id, expires_at) VALUES ('${await hash("session-value")}', 7, 4000000000)`,
      "INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 2, 1000000)",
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
});

test("1 時間ごとの片付けが、削除中の画像を、本物の binding の先から消す", async () => {
  const bindings = await miniflare.getBindings<
    Record<"IMAGES" | "STOPPED" | "UPLOADS", R2Bucket> & { DATABASE: D1Database }
  >();
  const { DATABASE: database, IMAGES: images, STOPPED: stopped, UPLOADS: uploads } = bindings;
  const worker = await miniflare.getWorker();
  const clean = () => worker.scheduled({ scheduledTime: new Date(), cron: "0 * * * *" });
  const readKeys = () =>
    Promise.all([images, stopped, uploads].map(async (bucket) => (await bucket.list()).objects.map(({ key }) => key)));

  // 前のテストで発行した 2 枚のうち、1 枚を 1 時間より前に消したことにする
  const { results } = await database.prepare("SELECT id FROM images ORDER BY id").all<{ id: string }>();
  const [deleted, kept] = results.map(({ id }) => id);
  assert.ok(deleted && kept);
  await database
    .prepare("UPDATE images SET state = 'deleting', state_changed_at = unixepoch() - 3600 WHERE id = ?1")
    .bind(deleted)
    .run();
  for (const [bucket, key] of [
    [stopped, `i/${deleted}.gif`],
    [uploads, `upload/${deleted}.gif`],
  ] as const) {
    await bucket.put(key, GIF);
  }

  // 最初の回は、日時を書くだけ
  assert.equal((await clean()).outcome, "ok");
  assert.deepEqual(
    (await readKeys()).map((keys) => keys.length),
    [2, 2, 1],
  );
  assert.equal((await clean()).outcome, "ok");
  assert.deepEqual(await readKeys(), [[`i/${kept}.gif`], ["last-run.txt"], []]);
  const rows = await database.prepare("SELECT id FROM images").all<{ id: string }>();
  assert.deepEqual(
    rows.results.map(({ id }) => id),
    [kept],
  );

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
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      path,
    );
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
  }
});
