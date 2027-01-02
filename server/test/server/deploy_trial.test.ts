// デプロイの確認で使う、発行から 404 までの手順を、API と画像の Worker のコードに対して動かす。
import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGING } from "../../../hosts.ts";
import { createTrial, GIF } from "../../../tools/deploy/trial.ts";
import imageWorker from "../../build/dev/javascript/server/server/image_worker.ts";
import { createEnv, send } from "./api_env.ts";
import { backend } from "./backend.ts";
import { createBucket } from "./image/bucket.ts";
import { createTrialDatabase, WORKER } from "./trial_database.ts";

const VERSION = "version-id";

async function create() {
  const database = await backend.connect();
  const { createQuery, exec } = await createTrialDatabase(database);
  await exec("INSERT INTO accounts (id, is_allowed) VALUES (7, 1)");
  const calls: string[] = [];
  const [uploads, images, stopped] = ["uploads", "images", "stopped"].map((name) => createBucket(name, calls));
  assert.ok(uploads && images && stopped);
  const env = {
    ...createEnv(database),
    ...{ ORIGIN: `https://${STAGING.screen}`, IMAGE_ORIGIN: `https://${STAGING.image}` },
    ...{ UPLOADS: uploads.bucket, IMAGES: images.bucket, STOPPED: stopped.bucket },
  };
  const readImage = async (key: string) => {
    const stored = images.objects.get(key);
    return stored
      ? { httpEtag: '"etag"', size: stored.bytes.length, body: new Blob([stored.bytes.slice()]).stream() }
      : null;
  };
  const imageEnv = { IMAGES: { get: readImage, head: readImage }, VERSION: { id: VERSION } };
  const logs: string[] = [];
  const trial = createTrial(WORKER, {
    ...{ key: "key", createQuery, wait: async () => {}, now: () => 0, log: (message: string) => logs.push(message) },
    fetch: async (input, init = {}) => {
      const length = init.body instanceof Uint8Array ? { "content-length": String(init.body.length) } : {};
      const request = new Request(String(input), { ...init, headers: { ...Object(init.headers), ...length } });
      if (new URL(request.url).host === STAGING.screen) return send(request, env);
      return Reflect.apply(imageWorker.fetch, imageWorker, [request, imageEnv]);
    },
  });
  assert.ok(trial);
  return { trial, exec, logs, objects: [uploads, images, stopped].map((bucket) => bucket.objects) };
}

test("発行、表示、削除、404 までを続けて 2 回通し、画像もセッションも残さない", async () => {
  const { trial, exec, logs, objects } = await create();
  // 1 日の上限は 1 枚
  for (let count = 1; count <= 2; count++) {
    assert.equal(await trial.prepare(), "ready");
    assert.equal(await trial.run(VERSION), "verified", logs.join("\n"));
    assert.equal(await trial.clean(), true);
    assert.deepEqual(await exec("SELECT count(*) AS count FROM images WHERE state = 'deleting' AND account_id = -1"), [
      { count },
    ]);
    assert.deepEqual(await exec("SELECT bytes FROM usage_total"), [{ bytes: count * GIF.length }]);
  }
  assert.deepEqual(
    objects.map(({ size }) => size),
    [0, 0, 0],
  );
  assert.deepEqual(await exec("SELECT * FROM sessions"), []);
  assert.deepEqual(await exec("SELECT * FROM usage_daily"), []);
  assert.deepEqual(await exec("SELECT * FROM accounts ORDER BY id"), [
    { id: -1, is_allowed: 1 },
    { id: 7, is_allowed: 1 },
  ]);
});

test("発行を止めるか、上限を下げるか、許可を外すと、API が断り、確かめられないことを、理由の名前と一緒に出す", async () => {
  for (const sql of [
    "UPDATE settings SET is_stopped = 1",
    "UPDATE settings SET stopped_until = unixepoch() + 100",
    "DELETE FROM settings",
    "UPDATE settings SET total_bytes_limit = 1",
    "UPDATE settings SET daily_image_limit = 0",
    "UPDATE accounts SET is_allowed = 0",
  ]) {
    const { trial, exec, logs, objects } = await create();
    assert.equal(await trial.prepare(), "ready");
    await exec(sql);
    assert.equal(await trial.run(VERSION), "unverified", `${sql}\n${logs.join("\n")}`);
    assert.equal(await trial.prepare(), "unverified", sql);
    // 発行を断られたときと、準備で読んだときの理由が同じ
    assert.match(logs[0] ?? "", /発行が断られるので、確かめられない（[a-z-]+）$/);
    assert.deepEqual(logs, [logs[0], logs[0]]);
    assert.deepEqual(
      objects.map(({ size }) => size),
      [0, 0, 0],
    );
  }
});

test("片付けの後は、作ったセッションで発行できない", async () => {
  const { trial, logs } = await create();
  assert.equal(await trial.prepare(), "ready");
  assert.equal(await trial.clean(), true);
  assert.equal(await trial.run(VERSION), "failed");
  assert.deepEqual(logs, ["発行の確認に失敗した: 発行できない（HTTP 401、not-logged-in）"]);
});
