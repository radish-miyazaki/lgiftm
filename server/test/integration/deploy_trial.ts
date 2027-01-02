// デプロイの確認で使う、発行から 404 までの手順を、cf build で作った 2 つの Worker に対して動かす。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { STAGING } from "../../../hosts.ts";
import { createQuery, type Run } from "../../../tools/deploy/cf.ts";
import { createTrial } from "../../../tools/deploy/trial.ts";
import { start } from "../server/build_output.ts";
import { holdStatements } from "../server/held_statements.ts";
import { createTrialDatabase, WORKER } from "../server/trial_database.ts";

const IMAGE_WORKER = "lgiftm-img-staging";
const miniflare = start("default", IMAGE_WORKER);
after(() => miniflare.dispose());

test("ビルドした 2 つの Worker で、発行、表示、削除、404 までを続けて 2 回通す", async () => {
  const bindings = await miniflare.getBindings<
    Record<"IMAGES" | "STOPPED" | "UPLOADS", R2Bucket> & { DATABASE: D1Database }
  >();
  const { createQuery, exec } = await createTrialDatabase(holdStatements(bindings.DATABASE));

  const images = await miniflare.getWorker(IMAGE_WORKER);
  const logs: string[] = [];
  const trial = createTrial(WORKER, {
    ...{ key: "key", createQuery, now: Date.now, log: (message: string) => logs.push(message) },
    // 5 秒や 25 秒の待ち時間を、短くする
    wait: (milliseconds) => setTimeout(milliseconds / 100),
    fetch: async (input, init = {}) => {
      // Miniflare には、時間の上限を渡さない
      const { signal: _, ...rest } = init;
      const url = String(input);
      const isImage = new URL(url).host === STAGING.image;
      const response = isImage
        ? await Reflect.apply(images.fetch, images, [url, rest])
        : await Reflect.apply(miniflare.dispatchFetch, miniflare, [url, rest]);
      return new Response(response.status === 204 ? null : await response.arrayBuffer(), {
        status: response.status,
        headers: [...response.headers],
      });
    },
  });
  assert.ok(trial);
  const { id } = Object(await (await miniflare.dispatchFetch(`https://${STAGING.screen}/api/version`)).json());

  for (const count of [1, 2]) {
    assert.equal(await trial.prepare(), "ready", logs.join("\n"));
    assert.equal(await trial.run(id), "verified", logs.join("\n"));
    assert.equal(await trial.clean(), true);
    assert.deepEqual(
      await exec("SELECT account_id, state FROM images"),
      Array(count).fill({ account_id: -1, state: "deleting" }),
    );
  }
  for (const bucket of [bindings.IMAGES, bindings.STOPPED, bindings.UPLOADS]) {
    assert.deepEqual((await bucket.list()).objects, []);
  }
  assert.deepEqual(await exec("SELECT * FROM sessions"), []);
  assert.deepEqual(await exec("SELECT * FROM usage_daily"), []);
});

test("cf が返す D1 の結果を読み取り、「-」で始まる値もそのまま渡す", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cf-"));
  const cf = join(import.meta.dirname, "../../../node_modules/.bin/cf");
  const env = { PATH: process.env["PATH"], HOME: directory, CI: "true", CF_SEND_TELEMETRY: "false", DO_NOT_TRACK: "1" };
  // Cloudflare にはつながず、手元のデータベースを使う
  const run: Run = (args) =>
    new Promise((resolve, reject) => {
      const child = spawn(cf, [...args, "--local", "--persist-to", directory], { env, timeout: 40_000 });
      let [stdout, stderr] = ["", ""];
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr, uploaded: "" }));
    });
  const rows = await createQuery(run)(WORKER.database)([
    { sql: "CREATE TABLE a (hash TEXT, id INTEGER) STRICT" },
    { sql: "INSERT INTO a VALUES (?1, -1)", params: ["-hash_"] },
    { sql: "SELECT hash, id, id = -1 AS is_same FROM a WHERE hash = ?1", params: ["-hash_"] },
  ]);
  assert.deepEqual(rows, [[], [], [{ hash: "-hash_", id: -1, is_same: 1 }]]);
});
