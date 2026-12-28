// Cloudflare にも、ほかの外部にも接続しない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkBuild } from "./build.ts";
import { createCloudflare, type Run } from "./cf.ts";
import { createConfirm } from "./confirm.ts";
import { deploy, type Share } from "./deploy.ts";

const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "33333333-3333-4333-8333-333333333333";
const COMMIT = "a".repeat(40);
const wait = async () => {};

// デプロイの状態を持つ偽の Cloudflare で実行する。fails には、失敗させる操作の番号（1 から）を渡す
async function run(
  { place = [], confirm = [], latest = true, upload = true, applied = false, migration = "" } = {} as {
    place?: number[];
    confirm?: number[];
    latest?: boolean;
    upload?: boolean;
    // 失敗したデプロイの命令も、反映される
    applied?: boolean;
    // D1 に適用していない migration があるとき。「失敗」は例外を投げ、「何もしない」は適用せずに終わる
    migration?: "" | "適用済み" | "成功" | "失敗" | "何もしない";
  },
) {
  let shares: Share[] = [{ id: OLD, percentage: 100 }];
  const calls: string[] = [];
  const logs: string[] = [];
  let placed = 0;
  let confirmed = 0;
  let pending = migration === "適用済み" ? [] : ["0001_a.sql"];
  const outcome = await deploy({
    commit: COMMIT,
    database: migration ? "database" : undefined,
    cloudflare: {
      current: async () => OLD,
      async bookmark(database) {
        calls.push(`bookmark ${database}`);
        return "0-1";
      },
      pending: async () => pending,
      async migrate(database) {
        calls.push(`migrate ${database}`);
        if (migration === "失敗") throw new Error("適用の失敗");
        if (migration === "成功") pending = [];
      },
      async upload() {
        calls.push("upload");
        if (!upload) throw new Error("アップロードの失敗");
        return NEW;
      },
      async place(next) {
        calls.push(next.map(({ id, percentage }) => `${id === OLD ? "old" : "new"}@${percentage}`).join(" "));
        const fails = place.includes(++placed);
        if (!fails || applied) shares = next;
        if (fails) throw new Error("デプロイの失敗");
      },
    },
    async confirm({ id }, how) {
      calls.push(`${how} ${id === OLD ? "old" : "new"}`);
      if (confirm.includes(++confirmed)) throw new Error("確認の失敗");
      const full = shares.find(({ percentage }) => percentage === 100)?.id;
      assert.ok(how === "direct" ? shares.some((share) => share.id === id) : full === id);
    },
    isLatest: async () => latest,
    log: (message) => logs.push(message),
  }).catch((error: unknown) => String(error));
  return { outcome, calls, logs, full: shares.find(({ percentage }) => percentage === 100)?.id };
}

const RESTORE = ["old@100", "public old"];

test("0% で確かめてから 100% にする", async () => {
  const { outcome, calls, full } = await run();
  assert.equal(outcome, "deployed");
  assert.deepEqual(calls, ["upload", "old@100 new@0", "direct new", "new@100", "public new"]);
  assert.equal(full, NEW);
});

test("D1 の復元地点を記録し、migration を適用してからアップロードする", async () => {
  const { outcome, calls, logs } = await run({ migration: "成功" });
  assert.equal(outcome, "deployed");
  assert.deepEqual(calls.slice(0, 3), ["bookmark database", "migrate database", "upload"]);
  assert.deepEqual(logs.slice(1, 3), ["D1 の復元地点: 0-1", "適用する migration: 0001_a.sql"]);

  const applied = await run({ migration: "適用済み" });
  assert.deepEqual(applied.calls.slice(0, 2), ["bookmark database", "upload"]);
});

test("migration を適用できなければ、アップロードしない", async () => {
  for (const [migration, expected] of [
    ["失敗", /適用の失敗/],
    ["何もしない", /残っている/],
  ] as const) {
    const { outcome, calls, full } = await run({ migration });
    assert.match(outcome, expected);
    assert.deepEqual(calls, ["bookmark database", "migrate database"]);
    assert.equal(full, OLD);
  }
});

test("main に新しい commit があれば、何もしない", async () => {
  const { outcome, calls } = await run({ latest: false, migration: "成功" });
  assert.equal(outcome, "outdated");
  assert.deepEqual(calls, []);
});

test("アップロードに失敗したら、デプロイを変えずに失敗にする", async () => {
  const { outcome, calls, full } = await run({ upload: false });
  assert.match(outcome, /アップロードの失敗/);
  assert.deepEqual(calls, ["upload"]);
  assert.equal(full, OLD);
});

test("0% で確かめられなければ、100% にせずに戻す", async () => {
  const { outcome, calls, full } = await run({ confirm: [1] });
  assert.equal(outcome, "restored");
  assert.deepEqual(calls.slice(3), RESTORE);
  assert.ok(!calls.includes("new@100"));
  assert.equal(full, OLD);
});

test("100% で確かめられなければ戻す", async () => {
  const { outcome, calls, full } = await run({ confirm: [2] });
  assert.equal(outcome, "restored");
  assert.deepEqual(calls.slice(-3), ["public new", ...RESTORE]);
  assert.equal(full, OLD);
});

test("失敗と表示されたデプロイが反映されていても戻す", async () => {
  for (const place of [[1], [2]]) {
    const { outcome, calls, full } = await run({ place, applied: true });
    assert.equal(outcome, "restored");
    assert.deepEqual(calls.slice(-2), RESTORE);
    assert.equal(full, OLD);
  }
});

test("戻す操作か、その確認に失敗したら、戻せなかったことを返す", async () => {
  for (const failures of [{ confirm: [2], place: [3] }, { confirm: [1], place: [2] }, { confirm: [2, 3] }]) {
    const { outcome, logs } = await run(failures);
    assert.equal(outcome, "restore-failed");
    assert.match(logs.at(-1) ?? "", /戻せなかった。手で戻す必要がある/);
  }
});

function fake(result: Partial<Awaited<ReturnType<Run>>>) {
  const calls: string[][] = [];
  const cloudflare = createCloudflare("worker", async (args) => {
    calls.push(args);
    return { code: 0, stdout: "", stderr: "", uploaded: "", ...result };
  });
  return { calls, cloudflare };
}

test("いま 100% でデプロイしているバージョンを読み取る", async () => {
  const list = (deployments: unknown) => fake({ stdout: JSON.stringify({ deployments }) }).cloudflare.current();
  const full = { versions: [{ version_id: OLD, percentage: 100 }] };
  const split = {
    versions: [
      { version_id: NEW, percentage: 0 },
      { version_id: OLD, percentage: 100 },
    ],
  };
  assert.equal(await list([full, { versions: [{ version_id: NEW, percentage: 100 }] }]), OLD);
  assert.equal(await list([split]), OLD);
  const half = { versions: [NEW, OLD].map((id) => ({ version_id: id, percentage: 50 })) };
  for (const deployments of [[half, full], [], undefined]) {
    await assert.rejects(list(deployments), /100% でデプロイしているバージョンがない/);
  }
  await assert.rejects(list([{ versions: [{ version_id: "latest", percentage: 100 }] }]), /ID がない/);
});

test("アップロードしたバージョンの ID を、cf が書いたファイルから読み取る", async () => {
  const entry = (id: unknown) => JSON.stringify({ type: "version-upload", version_id: id });
  const { calls, cloudflare } = fake({ uploaded: `{"type":"other"}\n${entry(NEW)}\n` });
  assert.equal(await cloudflare.upload(COMMIT), NEW);
  assert.deepEqual(calls, [["workers", "versions", "create", "--prebuilt", "--worker", "worker", "--tag", COMMIT]]);
  for (const uploaded of ["", "{", entry(null), entry("33333333"), entry(`${NEW}x`)]) {
    await assert.rejects(fake({ uploaded }).cloudflare.upload(COMMIT), /ID がない/);
  }
});

test("D1 の復元地点と、適用していない migration を読み取る", async () => {
  const { calls, cloudflare } = fake({ stdout: JSON.stringify({ bookmark: "0000000a-0000000b-00004c6d-8e61" }) });
  assert.equal(await cloudflare.bookmark(OLD), "0000000a-0000000b-00004c6d-8e61");
  await cloudflare.migrate(OLD);
  const directory = join(import.meta.dirname, "../../server/migrations");
  assert.deepEqual(calls, [
    ["d1", "time-travel", "get-bookmark", OLD],
    ["d1", "migrations", "apply", OLD, "--dir", directory],
  ]);
  for (const value of [{}, { bookmark: "" }, { bookmark: "a b" }, [], undefined]) {
    await assert.rejects(fake({ stdout: JSON.stringify(value) ?? "" }).cloudflare.bookmark(OLD), /復元地点がない/);
  }

  const pending = fake({ stdout: "[]" });
  await pending.cloudflare.pending(OLD);
  assert.deepEqual(pending.calls, [["d1", "migrations", "list", OLD, "--dir", directory]]);
  const list = (value: unknown) => fake({ stdout: JSON.stringify(value) ?? "" }).cloudflare.pending(OLD);
  assert.deepEqual(await list([{ Name: "0001_a.sql" }, { Name: "0002_b.sql" }]), ["0001_a.sql", "0002_b.sql"]);
  assert.deepEqual(await list([]), []);
  await assert.rejects(list(undefined), /一覧がない/);
  await assert.rejects(list([{ name: "0001_a.sql" }]), /名前がない/);
});

test("割合を JSON で渡し、合計が 100% でなければデプロイしない", async () => {
  const { calls, cloudflare } = fake({});
  await cloudflare.place([
    { id: OLD, percentage: 100 },
    { id: NEW, percentage: 0 },
  ]);
  assert.deepEqual(JSON.parse(calls[0]?.at(-1) ?? ""), [
    { version_id: OLD, percentage: 100 },
    { version_id: NEW, percentage: 0 },
  ]);
  for (const percentage of [0, 50, 101]) {
    await assert.rejects(cloudflare.place([{ id: NEW, percentage }]), /合計が 100% ではない/);
  }
  assert.equal(calls.length, 1);
});

test("cf の失敗は、番号だけを表示する", async () => {
  const error = {
    kind: "api",
    message: "account 0123 token-value",
    status: 403,
    errors: [{ code: 10000, message: "x" }],
  };
  const stderr = `token-value https://example.com\n${JSON.stringify({ error })}\n`;
  await assert.rejects(fake({ code: 1, stderr }).cloudflare.current(), {
    message: "デプロイの取得に失敗した（403、10000）",
  });
  await assert.rejects(fake({ code: null, stderr: "token-value" }).cloudflare.upload(COMMIT), {
    message: "アップロードに失敗した（番号なし）",
  });
});

function answer(responses: (Response | Error)[]) {
  const requests: { url: string; override: string | null }[] = [];
  const confirm = createConfirm({
    origin: "https://worker.secret.workers.dev",
    worker: "worker",
    wait,
    fetch: async (url, init) => {
      const override = new Headers(init?.headers).get("cloudflare-workers-version-overrides");
      requests.push({ url: String(url), override });
      const response = responses.length > 1 ? responses.shift()! : responses[0]!;
      if (response instanceof Error) throw response;
      return response.clone();
    },
  });
  return { requests, confirm };
}

test("0% のバージョンはヘッダーで指定し、100% では指定しない", async () => {
  const { requests, confirm } = answer([Response.json({ id: NEW, commit: COMMIT })]);
  await confirm({ id: NEW, commit: COMMIT }, "direct");
  await confirm({ id: NEW, commit: COMMIT }, "public");
  assert.deepEqual(requests, [
    { url: "https://worker.secret.workers.dev/api/version", override: `worker="${NEW}"` },
    { url: "https://worker.secret.workers.dev/api/version", override: null },
  ]);
});

test("期待したバージョンが応答するまで繰り返す", async () => {
  const { requests, confirm } = answer([
    new Error("接続できない"),
    new Response(null, { status: 404 }),
    Response.json({ id: OLD, commit: COMMIT }),
    Response.json({ id: NEW, commit: COMMIT }),
  ]);
  await confirm({ id: NEW, commit: COMMIT }, "public");
  assert.equal(requests.length, 4);
});

test("200 でも、違うバージョンか commit なら失敗にし、URL は表示しない", async () => {
  const cases: [Response | Error, RegExp][] = [
    [Response.json({ id: OLD, commit: COMMIT }), /違うバージョン/],
    [Response.json({ id: NEW, commit: "" }), /commit が違う/],
    [new Response("本文"), /読み取れない/],
    [new Error("https://worker.secret.workers.dev"), /読み取れない/],
  ];
  for (const [response, expected] of cases) {
    await assert.rejects(answer([response]).confirm({ id: NEW, commit: COMMIT }, "public"), (error: Error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
  }
});

test("戻す練習の指定は、ほかの Worker ではデプロイの前に失敗する", () => {
  const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "main.ts")], {
    env: {
      ...{ PATH: "/usr/bin", WORKER: "lgiftm-api", WORKER_ORIGIN: "https://example.com", REHEARSE_FAILURE: "true" },
      ...{ GITHUB_REPOSITORY: "o/r", GITHUB_SHA: COMMIT, CLOUDFLARE_API_TOKEN: "x", CLOUDFLARE_ACCOUNT_ID: "x" },
    },
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.match(stderr, /staging だけで使える/);
});

async function build(mode: unknown, names: string[], env?: unknown, assets?: unknown) {
  const output = await mkdtemp(join(tmpdir(), "build-"));
  await writeFile(join(output, "config.json"), JSON.stringify({ buildContext: { mode } }));
  for (const [index, name] of names.entries()) {
    const directory = join(output, "workers", String(index));
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "worker.config.json"), JSON.stringify({ name, env, assets }));
  }
  return output;
}

test("ビルドの mode と Worker の名前が、デプロイする Worker と合うときだけ進む", async () => {
  await checkBuild(await build("staging", ["lgiftm-api-staging"]), "lgiftm-api-staging");
  await checkBuild(await build("production", ["lgiftm-api"]), "lgiftm-api");

  const check = async (mode: unknown, names: string[], worker = "lgiftm-api") =>
    checkBuild(await build(mode, names), worker);
  await assert.rejects(check("staging", ["lgiftm-api-staging"]), /--mode production でビルドしていない/);
  await assert.rejects(check(undefined, ["lgiftm-api"]), /--mode production でビルドしていない/);
  await assert.rejects(check("production", ["lgiftm-api-staging"]), /名前が lgiftm-api ではない/);
  await assert.rejects(check("production", []), /1 つではない/);
  await assert.rejects(check("production", ["lgiftm-api", "other"]), /1 つではない/);
  await assert.rejects(check("production", ["other"], "other"), /デプロイできる Worker ではない/);
  await assert.rejects(checkBuild(join(tmpdir(), "no-such-build"), "lgiftm-api"), /読み取れない/);
});

test("必須の項目がない binding と、一覧にない種類の binding を断る", async () => {
  const check = async (env: unknown) => checkBuild(await build("production", ["lgiftm-api"], env), "lgiftm-api");
  const VERSION = { type: "version-metadata" };
  const DB = { type: "d1", id: OLD };
  assert.equal(await check({ VERSION, DB, IMAGES: { type: "r2", name: "images" } }), OLD);
  assert.equal(await check({ VERSION }), undefined);
  await assert.rejects(check({ DB, OTHER: { type: "d1", id: NEW } }), /2 つ以上ある/);

  await assert.rejects(check({ VERSION, DB: { type: "d1", name: "database" } }), /id がない: DB/);
  await assert.rejects(check({ VERSION, DB: { type: "d1", id: "" } }), /id がない: DB/);
  await assert.rejects(check({ VERSION, IMAGES: { type: "r2" } }), /name がない: IMAGES/);
  await assert.rejects(check({ VERSION, CACHE: { type: "kv", id: OLD } }), /使ってよい種類の binding ではない: CACHE/);
  await assert.rejects(check({ VERSION: null }), /使ってよい種類の binding ではない: VERSION/);
  await assert.rejects(check("VERSION"), /binding を読み取れない/);
});

test("静的アセットを使う Worker のビルドに、画面とヘッダーがなければ断る", async () => {
  const output = await build("production", ["lgiftm-api"], undefined, {});
  const folder = join(output, "workers/0/assets");
  await assert.rejects(checkBuild(output, "lgiftm-api"), /index\.html がない/);
  await mkdir(folder);
  await writeFile(join(folder, "index.html"), "");
  await assert.rejects(checkBuild(output, "lgiftm-api"), /_headers がない/);
  await writeFile(join(folder, "_headers"), "");
  await checkBuild(output, "lgiftm-api");
});
