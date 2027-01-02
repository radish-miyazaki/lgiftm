// Cloudflare にも、ほかの外部にも接続しない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkBuild, type Worker } from "./build.ts";
import { createCloudflare, type Run } from "./cf.ts";
import { chooseSample, chooseTarget, createConfirm, createConfirmImage } from "./confirm.ts";
import { OUTCOMES } from "../notify/messages.ts";
import { deploy, deployAll, isSuccess, type Options, type Settings, type Share } from "./deploy.ts";

const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "33333333-3333-4333-8333-333333333333";
const COMMIT = "a".repeat(40);
const CLOSED: Settings = { workersDev: false, previews: false, logs: { enabled: true } };
const wait = async () => {};

// デプロイの状態を持つ偽の Cloudflare で実行する。fails には、失敗させる操作の番号（1 から）を渡す
async function run(
  {
    place = [],
    confirm = [],
    image = "ない",
    settings = [],
    state = CLOSED,
    upload = true,
    applied = false,
    migration = "",
    trial = "ない",
  } = {} as {
    place?: number[];
    confirm?: number[];
    // 公開中の画像の確認。「ない」は、画像を返さない Worker
    image?: "ない" | "成功" | "失敗";
    settings?: number[];
    state?: Settings;
    upload?: boolean;
    // 失敗したデプロイの命令も、反映される
    applied?: boolean;
    // D1 に適用していない migration があるとき。「失敗」は例外を投げ、「何もしない」は適用せずに終わる
    migration?: "" | "適用済み" | "成功" | "失敗" | "何もしない";
    // 発行から削除までを試した結果。「準備で」は、試す前に分かったとき
    trial?: "ない" | "成功" | "失敗" | "確かめられない" | "準備で失敗" | "準備で断られる";
  },
) {
  let shares: Share[] = [{ id: OLD, percentage: 100 }];
  const calls: string[] = [];
  const logs: string[] = [];
  let placed = 0;
  let confirmed = 0;
  let checked = 0;
  let pending = migration === "適用済み" ? [] : ["0001_a.sql"];
  const outcome = await deploy({
    commit: COMMIT,
    database: migration ? "database" : undefined,
    cloudflare: {
      current: async () => OLD,
      async settings() {
        calls.push("settings");
        if (settings.includes(++checked)) throw new Error("設定の失敗");
        return state;
      },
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
    confirmImage:
      image === "ない"
        ? undefined
        : async (id) => {
            calls.push(`image ${id === OLD ? "old" : "new"}`);
            if (image === "失敗") throw new Error("画像の失敗");
          },
    trial:
      trial === "ない"
        ? undefined
        : {
            async prepare() {
              calls.push("prepare");
              if (trial === "準備で失敗") return "failed";
              return trial === "準備で断られる" ? "unverified" : "ready";
            },
            async run(id) {
              assert.equal(shares.find(({ percentage }) => percentage === 100)?.id, id);
              calls.push(`trial ${id === OLD ? "old" : "new"}`);
              return trial === "成功" ? "verified" : trial === "失敗" ? "failed" : "unverified";
            },
            async clean() {
              calls.push("clean");
              return true;
            },
          },
    log: (message) => logs.push(message),
  }).catch((error: unknown) => String(error));
  return { outcome, calls, logs, full: shares.find(({ percentage }) => percentage === 100)?.id };
}

const RESTORE = ["old@100", "public old"];

test("0% で確かめてから 100% にする", async () => {
  const { outcome, calls, full } = await run();
  assert.equal(outcome, "deployed");
  assert.deepEqual(calls, [
    ...["settings", "upload", "old@100 new@0", "direct new"],
    ...["new@100", "settings", "public new"],
  ]);
  assert.equal(full, NEW);
});

test("D1 の復元地点を記録し、migration を適用してからアップロードする", async () => {
  const { outcome, calls, logs } = await run({ migration: "成功" });
  assert.equal(outcome, "deployed");
  assert.deepEqual(calls.slice(0, 4), ["settings", "bookmark database", "migrate database", "upload"]);
  assert.deepEqual(logs.slice(3, 5), ["D1 の復元地点: 0-1", "適用する migration: 0001_a.sql"]);

  const applied = await run({ migration: "適用済み" });
  assert.deepEqual(applied.calls.slice(0, 3), ["settings", "bookmark database", "upload"]);
});

test("migration を適用できなければ、アップロードしない", async () => {
  for (const [migration, expected] of [
    ["失敗", /適用の失敗/],
    ["何もしない", /残っている/],
  ] as const) {
    const { outcome, calls, full } = await run({ migration });
    assert.match(outcome, expected);
    assert.deepEqual(calls, ["settings", "bookmark database", "migrate database"]);
    assert.equal(full, OLD);
  }
});

test("100% にした後に発行を試し、最後に片付ける", async () => {
  const before = [
    "settings",
    "bookmark database",
    "migrate database",
    "prepare",
    "upload",
    "old@100 new@0",
    "direct new",
  ];
  const full = [...before, "new@100", "settings", "public new", "trial new"];
  for (const [trial, outcome, calls, version] of [
    ["成功", "deployed", [...full, "clean"], NEW],
    ["確かめられない", "unverified", [...full, "clean"], NEW],
    // 先に前のバージョンに戻す
    ["失敗", "restored", [...full, ...RESTORE, "clean"], OLD],
    // 前回の残りは準備が片付けるので、もう一度は片付けない
    ["準備で断られる", "unverified", full.slice(0, -1), NEW],
    ["準備で失敗", "Error: 発行を試す準備ができないので、デプロイしない", [...before.slice(0, 4), "clean"], OLD],
  ] as const) {
    const actual = await run({ trial, migration: "成功" });
    assert.deepEqual([actual.outcome, actual.calls, actual.full], [outcome, calls, version], trial);
  }
});

test("発行を試す準備の後は、どこで失敗しても、戻した後に片付ける", async () => {
  const cases: [Parameters<typeof run>[0], string][] = [
    [{ upload: false }, "Error: アップロードの失敗"],
    [{ place: [1] }, "restored"],
    [{ confirm: [1] }, "restored"],
    [{ place: [2] }, "restored"],
    [{ settings: [2] }, "restored"],
    [{ confirm: [2] }, "restored"],
    [{ trial: "失敗", place: [3] }, "restore-failed"],
    [{ trial: "失敗", confirm: [3] }, "restore-failed"],
  ];
  for (const [failure, outcome] of cases) {
    const actual = await run({ trial: "成功", ...failure });
    assert.equal(actual.outcome, outcome);
    assert.equal(actual.calls.filter((call) => call === "clean").length, 1);
    assert.equal(actual.calls.at(-1), "clean");
  }
  // 準備で断られたときも、確認に失敗したら戻す
  const stopped = await run({ trial: "準備で断られる", confirm: [2] });
  assert.deepEqual([stopped.outcome, stopped.full, stopped.calls.slice(-2)], ["restored", OLD, RESTORE]);
  // 準備の前の失敗では、何もしない
  assert.ok(!(await run({ trial: "成功", settings: [1] })).calls.includes("clean"));
});

test("成功にする結果は、デプロイしたときと、古い commit だったときだけ", () => {
  assert.deepEqual(OUTCOMES.filter(isSuccess), ["deployed", "outdated"]);
});

test("アップロードに失敗したら、デプロイを変えずに失敗にする", async () => {
  const { outcome, calls, full } = await run({ upload: false });
  assert.match(outcome, /アップロードの失敗/);
  assert.deepEqual(calls, ["settings", "upload"]);
  assert.equal(full, OLD);
});

test("0% で確かめられなければ、100% にせずに戻す", async () => {
  const { outcome, calls, full } = await run({ confirm: [1] });
  assert.equal(outcome, "restored");
  assert.deepEqual(calls.slice(4), RESTORE);
  assert.ok(!calls.includes("new@100"));
  assert.equal(full, OLD);
});

test("100% で確かめられなければ戻す", async () => {
  const { outcome, calls, full } = await run({ confirm: [2] });
  assert.equal(outcome, "restored");
  assert.deepEqual(calls.slice(-3), ["public new", ...RESTORE]);
  assert.equal(full, OLD);
});

test("画像の Worker では、0% で公開中の画像を読み、読めなければ 100% にせずに戻す", async () => {
  const checked = ["settings", "upload", "old@100 new@0", "direct new", "image new"];
  const passed = await run({ image: "成功" });
  const deployed = [...checked, "new@100", "settings", "public new"];
  assert.deepEqual([passed.outcome, passed.full, passed.calls], ["deployed", NEW, deployed]);
  assert.deepEqual(passed.logs.slice(-5, -2), ["バージョンを確かめた", "公開中の画像を読んだ", "0% で確かめた"]);
  // 戻した後には画像を読まないので、画像がなくても、戻せたことが分かる
  const failed = await run({ image: "失敗" });
  assert.deepEqual([failed.outcome, failed.full, failed.calls], ["restored", OLD, [...checked, ...RESTORE]]);
  // どちらの段階で失敗したかが、ログから分かる
  assert.deepEqual(failed.logs.slice(-3), [
    "バージョンを確かめた",
    "失敗したので、前のバージョンに戻す: 画像の失敗",
    "前のバージョンに戻した",
  ]);
  const version = await run({ image: "成功", confirm: [1] });
  assert.deepEqual(version.logs.slice(-2), [
    "失敗したので、前のバージョンに戻す: 確認の失敗",
    "前のバージョンに戻した",
  ]);
  assert.ok(!version.logs.includes("バージョンを確かめた"));
  const other = await run();
  assert.deepEqual(other.logs.slice(-4, -2), ["バージョンを確かめた", "0% で確かめた"]);
});

test("設定を確かめられなければ、migration の前なら何も変えず、100% の後なら戻す", async () => {
  const first = await run({ settings: [1], migration: "成功" });
  assert.match(first.outcome, /設定の失敗/);
  assert.deepEqual(first.calls, ["settings"]);
  assert.equal(first.full, OLD);

  const second = await run({ settings: [2] });
  assert.equal(second.outcome, "restored");
  assert.deepEqual(second.calls.slice(-3), ["settings", ...RESTORE]);
  assert.equal(second.full, OLD);
});

test("workers.dev か Preview URLs が、有効か、分からなければ失敗にする", async () => {
  for (const [state, expected] of [
    [{ ...CLOSED, workersDev: true }, "workers.dev が有効になっている"],
    [{ ...CLOSED, previews: true }, "Preview URLs が有効になっている"],
    [{ ...CLOSED, workersDev: undefined }, "cf の応答に、workers.dev の設定がない"],
    [{ ...CLOSED, previews: undefined }, "cf の応答に、Preview URLs の設定がない"],
  ] as const) {
    const { outcome, calls } = await run({ state });
    assert.equal(outcome, `Error: ${expected}`);
    assert.deepEqual(calls, ["settings"]);
  }
  const { logs } = await run();
  assert.equal(logs.filter((line) => line === '設定を確かめた。ログの設定: {"enabled":true}').length, 2);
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
  const cloudflare = createCloudflare(
    "worker",
    async (args) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "", uploaded: "", ...result };
    },
    wait,
  );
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

test("Worker の設定から、開ける URL とログの設定だけを読み取る", async () => {
  const read = (value: unknown) => fake({ stdout: JSON.stringify(value) }).cloudflare.settings();
  const { calls, cloudflare } = fake({
    stdout: JSON.stringify({
      name: "secret",
      subdomain: { enabled: true, previews_enabled: false },
      observability: {
        ...{ enabled: true, head_sampling_rate: 1, redact_query_string: true, other: "secret" },
        logs: { enabled: false, invocation_logs: "secret", persist: true, destinations: ["secret"] },
        traces: { enabled: false, invocation_logs: false, destinations: [], first: 1, second: { a: "secret" } },
        issues: { enabled: true, name: "secret" },
      },
    }),
  });
  assert.deepEqual(await cloudflare.settings(), {
    workersDev: true,
    previews: false,
    logs: {
      ...{ enabled: true, head_sampling_rate: 1, unknown: ["redact_query_string", "other"] },
      // 真偽値でない invocation_logs も、値は出さない
      logs: { enabled: false, persist: true, destinations: 1, unknown: ["invocation_logs"] },
      traces: { enabled: false, invocation_logs: false, destinations: 0, unknown: ["first", "second"] },
      issues: { enabled: true, unknown: ["name"] },
    },
  });
  assert.deepEqual(calls, [["workers", "get", "--worker", "worker"]]);

  const NONE = { workersDev: undefined, previews: undefined, logs: { logs: {}, traces: {}, issues: {} } };
  assert.deepEqual(await read({ subdomain: { previews_enabled: false } }), { ...NONE, previews: false });
  assert.deepEqual(await read({ subdomain: { enabled: "false" }, observability: null }), NONE);

  // 応答の形が変わっても、値と、項目の名前ではないものは出さない
  const odd = { destinations: null, logs: { enabled: true }, list: ["secret"] };
  assert.deepEqual((await read({ subdomain: {}, observability: { logs: odd } })).logs["logs"], {
    unknown: ["destinations", "logs", "list"],
  });
  const names = [
    "https://worker.secret.workers.dev",
    "0123456789abcdef0123456789abcdef",
    "##[add-mask]x",
    "a\nb",
    "a\n",
    "a".repeat(41),
    "",
  ];
  const { logs } = await read({
    subdomain: {},
    observability: Object.fromEntries([...names, "a".repeat(40)].map((name) => [name, true])),
  });
  assert.deepEqual(logs, { ...NONE.logs, unknown: ["a".repeat(40)], unnamed: names.length });
});

test("Worker の設定を読めなければ、3 回まで試す", async () => {
  const ok = { code: 0, stdout: '{"subdomain":{}}', stderr: "", uploaded: "" };
  const failed = { ...ok, code: 1, stderr: JSON.stringify({ error: { status: 503 } }) };
  for (const [results, expected] of [
    [[failed, { ...ok, stdout: '{"ok":false}' }, ok], "成功"],
    [[failed, failed, failed, ok], "設定の取得に失敗した（503）"],
    [[failed, failed, { ...ok, stdout: "" }, ok], "cf の応答に、設定がない"],
  ] as const) {
    const waits: number[] = [];
    const rest = [...results];
    const { settings } = createCloudflare(
      "worker",
      async () => rest.shift()!,
      async (milliseconds) => waits.push(milliseconds),
    );
    const outcome = await settings().then(
      () => "成功",
      (error: Error) => error.message,
    );
    assert.deepEqual([outcome, waits], [expected, [2_000, 2_000]]);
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

const KEY = "staging-secret-key";

function answer(responses: (Response | Error)[], kind: Worker["kind"] = "api") {
  const requests: { url: string; override: string | null; key: string | null }[] = [];
  const confirm = createConfirm({
    origin: "https://worker.secret.workers.dev",
    worker: { name: "worker", kind },
    key: KEY,
    wait,
    fetch: async (url, init) => {
      const headers = new Headers(init?.headers);
      const override = headers.get("cloudflare-workers-version-overrides");
      requests.push({ url: String(url), override, key: headers.get("x-lgiftm-staging-key") });
      // 別の URL に移ると、合言葉もそこに送られる
      assert.equal(init?.redirect, "error");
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
    { url: "https://worker.secret.workers.dev/api/version", override: `worker="${NEW}"`, key: KEY },
    { url: "https://worker.secret.workers.dev/api/version", override: null, key: KEY },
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
    [new Error(`https://worker.secret.workers.dev ${KEY}`), /読み取れない/],
    [new Response(KEY, { status: 403 }), /HTTP 403/],
  ];
  for (const [response, expected] of cases) {
    await assert.rejects(answer([response]).confirm({ id: NEW, commit: COMMIT }, "public"), (error: Error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
  }
});

test("画像の Worker は、404 の応答に付いたバージョンの ID で確かめる", async () => {
  const reply = (id: string, status = 404) => new Response(null, { status, headers: { "x-version": id } });
  const { requests, confirm } = answer([reply(OLD), new Response(null, { status: 404 }), reply(NEW)], "image");
  await confirm({ id: NEW, commit: COMMIT }, "direct");
  assert.equal(requests.length, 3);
  // 画像の ID は、小文字と数字だけ
  assert.match(new URL(requests[0]!.url).pathname, /^\/i\/[A-Z]{26}\.gif$/);
  assert.equal(requests[0]!.override, `worker="${NEW}"`);

  for (const [response, expected] of [
    [reply(OLD), /違うバージョン/],
    [reply(NEW, 200), /HTTP 200/],
    [new Response(null, { status: 403 }), /HTTP 403/],
  ] as const) {
    await assert.rejects(answer([response], "image").confirm({ id: NEW }, "public"), expected);
  }
});

// 確認用の画像を読む。sent は、送った要求の URL と合言葉。waits は、読み直すまでに待った時間
async function readSample(responses: (Response | Error)[]) {
  const sent: string[] = [];
  const waits: number[] = [];
  const sample = { id: "a".repeat(26), sha256: createHash("sha256").update("画像").digest("hex") };
  const confirmImage = createConfirmImage(
    {
      origin: "https://worker.secret.workers.dev",
      worker: { name: "worker", kind: "image" },
      key: KEY,
      wait: async (milliseconds) => waits.push(milliseconds),
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        assert.equal(init?.redirect, "error");
        assert.equal(headers.get("cloudflare-workers-version-overrides"), `worker="${NEW}"`);
        sent.push(`${String(url)} ${headers.get("x-lgiftm-staging-key")}`);
        const response = responses.length > 1 ? responses.shift()! : responses[0]!;
        if (response instanceof Error) throw response;
        return response.clone();
      },
    },
    sample,
  );
  const error = await confirmImage(NEW).then(
    () => undefined,
    (reason: unknown) => String(reason),
  );
  return { error, sent, waits };
}
const image = (body: string | ReadableStream | null, status = 200, id = NEW) =>
  new Response(body, { status, headers: { "x-version": id } });

// 本文の途中で切れる応答
const cut = () => {
  const start = new TextEncoder().encode("画");
  let count = 0;
  const pull = (controller: ReadableStreamDefaultController) =>
    count++ === 0 ? controller.enqueue(start) : controller.error(new Error(KEY));
  return image(new ReadableStream({ pull }));
};

test("確認用の画像を 1 回読み、中身が同じなら成功にする", async () => {
  const url = `https://worker.secret.workers.dev/i/${"a".repeat(26)}.gif`;
  assert.deepEqual(await readSample([image("画像")]), { error: undefined, sent: [`${url} ${KEY}`], waits: [] });
});

test("確認用の画像がないときと、中身が違うときは、1 回で失敗にし、違う理由を出す", async () => {
  const hash = createHash("sha256").update("別の画像").digest("hex");
  for (const [response, expected] of [
    [image(null, 404), "Error: 確認用の画像がない（HTTP 404）"],
    [image("別の画像"), `Error: 確認用の画像の中身が違う（SHA-256 は ${hash}）`],
  ] as const) {
    const { error, sent } = await readSample([response, image("画像")]);
    assert.deepEqual([error, sent.length], [expected, 1]);
  }
});

test("確認用の画像は、期待したバージョンが 200 か 404 を返すまで読み直す", async () => {
  const late = [new Error(KEY), image("画像", 200, OLD), new Response(null, { status: 404 }), image(null, 503)];
  const { error, sent, waits } = await readSample([...late, cut(), image("画像")]);
  assert.deepEqual([error, sent.length, waits], [undefined, 6, Array(5).fill(5000)]);
  // 読み直した後でも、画像がなければ、その 1 回で失敗にする
  const missing = await readSample([image(null, 503), image(null, 404), image("画像")]);
  assert.deepEqual([missing.error, missing.sent.length], ["Error: 確認用の画像がない（HTTP 404）", 2]);

  for (const [response, reason] of [
    [image("画像", 200, OLD), "期待したバージョンを確かめられない（違うバージョンが応答した）"],
    [new Response(KEY, { status: 403 }), "期待したバージョンを確かめられない（HTTP 403）"],
    [new Error(KEY), "期待したバージョンを確かめられない（応答を読み取れない）"],
    [image("画像", 503), "確認用の画像を読めない（HTTP 503）"],
    [cut(), "確認用の画像を最後まで読めない"],
  ] as const) {
    const failed = await readSample([response]);
    assert.deepEqual([failed.error, failed.sent.length], [`Error: ${reason}`, 12]);
  }
});

test("確認用の画像を読むのは、staging の画像の Worker だけ", () => {
  const sample = chooseSample({ kind: "image", mode: "staging" });
  assert.match(sample?.id ?? "", /^[a-z0-9]{26}$/);
  assert.match(sample?.sha256 ?? "", /^[0-9a-f]{64}$/);
  assert.equal(chooseSample({ kind: "image", mode: "production" }), undefined);
  for (const mode of ["staging", "production"] as const) assert.equal(chooseSample({ kind: "api", mode }), undefined);
});

test("合言葉がなければ、ヘッダーを付けない", async () => {
  let names: string[] = [];
  const confirm = createConfirm({
    origin: "https://example.com",
    worker: { name: "worker", kind: "api" },
    key: undefined,
    wait,
    fetch: async (_, init) => {
      names = [...new Headers(init?.headers).keys()];
      return Response.json({ id: NEW });
    },
  });
  await confirm({ id: NEW }, "public");
  assert.deepEqual(names, ["user-agent"]);
});

type Result = "成功" | "確認の失敗" | "取得の失敗";

// latest は、main の最新かを調べるたびに返す値
async function runAll(results: Result[], latest: boolean[] = [true]) {
  const uploads: number[] = [];
  const logs: string[] = [];
  const workers = results.map((result, index): Options => ({
    commit: COMMIT,
    database: undefined,
    cloudflare: {
      async current() {
        if (result === "取得の失敗") throw new Error(result);
        return OLD;
      },
      bookmark: () => assert.fail(),
      pending: () => assert.fail(),
      migrate: () => assert.fail(),
      async upload() {
        uploads.push(index);
        return NEW;
      },
      settings: async () => CLOSED,
      place: async () => {},
    },
    confirm: async ({ id }) => assert.ok(result !== "確認の失敗" || id === OLD),
    confirmImage: undefined,
    trial: undefined,
    log: (message) => logs.push(`${index}: ${message}`),
  }));
  const isLatest = async () => latest.shift() ?? false;
  const outcome = await deployAll(workers, { isLatest, log: (message) => logs.push(message) }).catch(String);
  return { outcome, uploads, logs };
}

test("順にデプロイし、できなかったところで止める", async () => {
  for (const [results, outcome, uploads] of [
    [["成功", "成功"], "deployed", [0, 1]],
    [["確認の失敗", "成功"], "restored", [0]],
    [["成功", "確認の失敗"], "restored", [0, 1]],
    [["取得の失敗", "成功"], "Error: 取得の失敗", []],
    [["成功", "取得の失敗"], "Error: 取得の失敗", [0]],
  ] satisfies [Result[], string, number[]][]) {
    const actual = await runAll(results);
    assert.deepEqual([actual.outcome, actual.uploads], [outcome, uploads], results.join());
  }
  // 最初の取得で失敗しても、どの Worker かが分かる
  assert.equal((await runAll(["成功", "取得の失敗"])).logs.at(-1), "1: デプロイを始める");
});

test("main の最新かは、始める前に 1 回だけ調べる", async () => {
  assert.deepEqual(await runAll(["成功", "成功"], [false]), {
    outcome: "outdated",
    uploads: [],
    logs: ["main に新しい commit があるので、デプロイしない"],
  });
  // 1 つ目をデプロイしている間に main が進んでも、2 つ目もデプロイする
  const { outcome, uploads } = await runAll(["成功", "成功"], [true, false]);
  assert.deepEqual([outcome, uploads], ["deployed", [0, 1]]);
});

test("割り当てたホスト名で確かめ、staging だけに合言葉を付ける", () => {
  const host = "screen.example";
  const origin = `https://${host}`;
  assert.deepEqual(chooseTarget({ mode: "staging", host }, { STAGING_KEY: KEY }), { origin, key: KEY });
  assert.deepEqual(chooseTarget({ mode: "production", host }, { STAGING_KEY: KEY }), { origin, key: undefined });
  for (const STAGING_KEY of [undefined, ""]) {
    assert.throws(() => chooseTarget({ mode: "staging", host }, { STAGING_KEY }), /STAGING_KEY がない/);
  }
});

test("戻す練習の指定は、ほかの Worker ではデプロイの前に失敗する", () => {
  const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "main.ts")], {
    env: {
      ...{ PATH: "/usr/bin", WORKER: "lgiftm-api", REHEARSE_FAILURE: "true" },
      ...{ GITHUB_REPOSITORY: "o/r", GITHUB_SHA: COMMIT, CLOUDFLARE_API_TOKEN: "x", CLOUDFLARE_ACCOUNT_ID: "x" },
    },
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.match(stderr, /staging だけで使える/);
});

const VERSION = { type: "version-metadata" };
const IMAGES = { type: "r2", name: "images" };
const NAMES = ["lgiftm-api", "lgiftm-img"];

// envs は、Worker ごとの binding
async function build(mode: unknown, names: string[], envs: Record<string, unknown> = {}) {
  const output = await mkdtemp(join(tmpdir(), "build-"));
  await writeFile(join(output, "config.json"), JSON.stringify({ buildContext: { mode } }));
  for (const [index, name] of names.entries()) {
    const directory = join(output, "workers", String(index));
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "worker.config.json"),
      JSON.stringify({ name, env: name in envs ? envs[name] : { VERSION, IMAGES } }),
    );
  }
  return output;
}

test("ビルドの mode と Worker の名前が、デプロイする Worker と合うときだけ進む", async () => {
  const names = async (mode: string, built: string[], api: string) =>
    (await checkBuild(await build(mode, built), api)).map((worker) => [
      worker.name,
      worker.kind,
      worker.mode,
      worker.host,
    ]);
  // 画像の Worker を先にする
  assert.deepEqual(await names("staging", ["lgiftm-api-staging", "lgiftm-img-staging"], "lgiftm-api-staging"), [
    ["lgiftm-img-staging", "image", "staging", "img-staging.lgiftm.app"],
    ["lgiftm-api-staging", "api", "staging", "staging.lgiftm.app"],
  ]);
  assert.deepEqual(await names("production", ["lgiftm-api", "lgiftm-img"], "lgiftm-api"), [
    ["lgiftm-img", "image", "production", "img.lgiftm.app"],
    ["lgiftm-api", "api", "production", "lgiftm.app"],
  ]);

  const check = async (mode: unknown, names: string[], worker = "lgiftm-api") =>
    checkBuild(await build(mode, names), worker);
  await assert.rejects(check("staging", ["lgiftm-api-staging"]), /--mode production でビルドしていない/);
  await assert.rejects(check(undefined, ["lgiftm-api"]), /--mode production でビルドしていない/);
  await assert.rejects(check("production", ["lgiftm-api-staging"]), /lgiftm-api と lgiftm-img ではない/);
  for (const built of [
    [],
    ["lgiftm-img"],
    ["lgiftm-api"],
    ["lgiftm-api", "other"],
    ["lgiftm-api", "lgiftm-img-staging"],
    ["lgiftm-api", "lgiftm-api"],
    ["lgiftm-api", "lgiftm-img", "other"],
  ]) {
    await assert.rejects(check("production", built), /lgiftm-api と lgiftm-img ではない/, built.join());
  }
  await assert.rejects(check("production", ["other"], "other"), /デプロイできる Worker ではない/);
  await assert.rejects(checkBuild(join(tmpdir(), "no-such-build"), "lgiftm-api"), /読み取れない/);
});

// デプロイの命令だけが失敗する cf
const FAKE_CF = `#!/bin/sh
case "$2 $3" in
  "deployments list") echo '{"deployments":[{"versions":[{"version_id":"${OLD}","percentage":100}]}]}' ;;
  "get --worker") echo '{"subdomain":{"enabled":false,"previews_enabled":false}}' ;;
  "versions create") echo '{"type":"version-upload","version_id":"${NEW}"}' > "$WRANGLER_OUTPUT_FILE_PATH" ;;
  *) exit 1 ;;
esac
`;

test("戻せなかったときは、main.ts の終了コードを 1 にし、古い commit だったときは 0 にする", async () => {
  const root = await mkdtemp(join(tmpdir(), "deploy-main-"));
  const repository = join(import.meta.dirname, "../..");
  for (const name of ["tools", "hosts.ts", "package.json"]) {
    await cp(join(repository, name), join(root, name), { recursive: true });
  }
  const DB = { type: "d1", id: "8e0c2928-c313-4633-a3aa-872bf522f08f" };
  const built = await build("staging", ["lgiftm-api-staging", "lgiftm-img-staging"], {
    "lgiftm-api-staging": { VERSION, IMAGES, DB },
  });
  await cp(built, join(root, ".cloudflare/output/v1"), { recursive: true });
  await mkdir(join(root, "node_modules/.bin"), { recursive: true });
  await writeFile(join(root, "node_modules/.bin/cf"), FAKE_CF, { mode: 0o755 });

  for (const [main, outcome, exitCode] of [
    [COMMIT, "restore-failed", 1],
    ["b".repeat(40), "outdated", 0],
  ] as const) {
    const output = join(root, `${outcome}.txt`);
    const fakeFetch = `globalThis.fetch = async () => Response.json({ sha: "${main}" });`;
    const { status, stderr } = spawnSync(
      process.execPath,
      [`--import=data:text/javascript,${encodeURIComponent(fakeFetch)}`, join(root, "tools/deploy/main.ts")],
      {
        env: {
          ...{
            PATH: process.env["PATH"],
            TMPDIR: root,
            WORKER: "lgiftm-api-staging",
            STAGING_KEY: KEY,
            GITHUB_OUTPUT: output,
          },
          ...{ GITHUB_REPOSITORY: "o/r", GITHUB_SHA: COMMIT, CLOUDFLARE_API_TOKEN: "x", CLOUDFLARE_ACCOUNT_ID: "x" },
        },
        encoding: "utf8",
      },
    );
    assert.equal(status, exitCode, stderr);
    assert.equal(await readFile(output, "utf8").catch(() => stderr), `outcome=${outcome}\n`);
  }
});

test("必須の項目がない binding と、一覧にない種類の binding を断る", async () => {
  const check = async (env: unknown, name = "lgiftm-api") =>
    (await checkBuild(await build("production", NAMES, { [name]: env }), "lgiftm-api")).at(-1)?.database;
  const DB = { type: "d1", id: OLD };
  assert.equal(await check({ VERSION, DB, IMAGES }), OLD);
  assert.equal(await check({ VERSION, IMAGES }), undefined);
  const SECRET = { type: "secret" };
  const TEXT = { type: "text", value: "a" };
  const LIMIT = { type: "rate-limit", namespace: "1", simple: { limit: 1, period: 10 } };
  assert.equal(await check({ IMAGES, SECRET, TEXT, LIMIT }), undefined);
  // どれも、画像の Worker では断る
  for (const [name, binding] of Object.entries({ DB, SECRET, TEXT, LIMIT })) {
    const env = { VERSION, IMAGES, [name]: binding };
    await assert.rejects(check(env, "lgiftm-img"), new RegExp(`使ってよい種類の binding ではない: ${name}`));
  }
  await assert.rejects(check({ IMAGES, DB, OTHER: { type: "d1", id: NEW } }), /2 つ以上ある/);

  await assert.rejects(check({ IMAGES, DB: { type: "d1", name: "database" } }), /id がない: DB/);
  await assert.rejects(check({ IMAGES, DB: { type: "d1", id: "" } }), /id がない: DB/);
  await assert.rejects(check({ VERSION, IMAGES: { type: "r2" } }), /name がない: IMAGES/);
  for (const text of [{ type: "text" }, { type: "text", value: "" }]) {
    await assert.rejects(check({ IMAGES, TEXT: text }), /value がない: TEXT/);
  }
  assert.equal(await check({ IMAGES, LIMIT: { ...LIMIT, namespace: "1001" } }), undefined);
  for (const namespace of ["", " ", "0", "01", "-1", "1.5", "1a", "a1", "abc", 1, undefined]) {
    await assert.rejects(check({ IMAGES, LIMIT: { ...LIMIT, namespace } }), /1 以上の整数ではない: LIMIT/);
  }
  for (const scope of ["global", "colo", ""]) {
    await assert.rejects(check({ IMAGES, LIMIT: { ...LIMIT, scope } }), /scope は使わない: LIMIT/);
  }
  await assert.rejects(check({ IMAGES, CACHE: { type: "kv", id: OLD } }), /使ってよい種類の binding ではない: CACHE/);
  await assert.rejects(check({ IMAGES, VERSION: null }), /使ってよい種類の binding ではない: VERSION/);
  for (const env of ["VERSION", undefined]) await assert.rejects(check(env), /binding を読み取れない/);
});

test("画像の Worker に、バージョンと bucket の binding が 1 つずつなければ断る", async () => {
  for (const [env, expected] of [
    [{ IMAGES }, /version-metadata の binding が 1 つではない/],
    [{ VERSION, OTHER: VERSION, IMAGES }, /version-metadata の binding が 1 つではない/],
    [{ VERSION }, /r2 の binding が 1 つではない/],
    [{ VERSION, IMAGES, OTHER: IMAGES }, /r2 の binding が 1 つではない/],
  ] as const) {
    await assert.rejects(checkBuild(await build("production", NAMES, { "lgiftm-img": env }), "lgiftm-api"), expected);
  }
});

test("2 つの Worker の IMAGES が、同じ bucket でなければ断る", async () => {
  const UPLOADS = { type: "r2", name: "uploads" };
  const check = async (name: string, env: unknown) =>
    checkBuild(await build("production", NAMES, { [name]: env }), "lgiftm-api");
  // API の Worker は、ほかの bucket も使ってよい
  assert.deepEqual(
    (await check("lgiftm-api", { VERSION, IMAGES, UPLOADS })).map(({ images }) => images),
    ["images", "images"],
  );
  for (const name of NAMES) {
    await assert.rejects(check(name, { VERSION, IMAGES: UPLOADS }), /同じ bucket ではない/, name);
    await assert.rejects(check(name, { VERSION, OTHER: IMAGES }), /IMAGES がない/, name);
  }
  await assert.rejects(check("lgiftm-api", { VERSION, IMAGES: VERSION }), /IMAGES がない/);
});

const createHeaders = (source: string) => `/*
  Content-Security-Policy: default-src 'none'; img-src ${source}; script-src 'self'
`;

// ログインに使う URL など、ほかのホスト名があってもよい
const createScript = (origin: string) =>
  `const login = "https://github.com/login/oauth/authorize"; const createUrl = (id) => \`${origin}/i/\` + id + \`.gif\`;`;

test("静的アセットを使う Worker のビルドに、画面とヘッダーがなければ断る", async () => {
  const output = await build("production", NAMES);
  const folder = join(output, "workers/0");
  await writeFile(
    join(folder, "worker.config.json"),
    JSON.stringify({ name: "lgiftm-api", env: { VERSION, IMAGES }, assets: {} }),
  );
  await assert.rejects(checkBuild(output, "lgiftm-api"), /index\.html がない/);
  await mkdir(join(folder, "assets"));
  await writeFile(join(folder, "assets/index.html"), "");
  await assert.rejects(checkBuild(output, "lgiftm-api"), /_headers がない/);
  await writeFile(join(folder, "assets/_headers"), createHeaders("https://img.lgiftm.app"));
  await mkdir(join(folder, "assets/assets"));
  await writeFile(join(folder, "assets/assets/index.js"), createScript("https://img.lgiftm.app"));
  await checkBuild(output, "lgiftm-api");
});

test("画面のヘッダーの画像のホスト名と、JavaScript の画像の URL が、その環境のものだけでなければ断る", async () => {
  const staging = "https://img-staging.lgiftm.app";
  const production = "https://img.lgiftm.app";
  const productionNames = ["lgiftm-api", "lgiftm-img"] as const;
  const stagingNames = ["lgiftm-api-staging", "lgiftm-img-staging"] as const;
  const right = [createScript(production)];
  for (const [mode, names, headers, scripts, error] of [
    ["production", productionNames, createHeaders(production), right, undefined],
    ["production", productionNames, createHeaders(production), ["", createScript(production)], undefined],
    ["staging", stagingNames, createHeaders(staging), [createScript(staging)], undefined],
    ["production", productionNames, createHeaders(staging), right, /img-src が/],
    ["staging", stagingNames, createHeaders(production), [createScript(staging)], /img-src が/],
    ["production", productionNames, createHeaders(`${production} ${staging}`), right, /img-src が/],
    ["production", productionNames, createHeaders(`${production}.example`), right, /img-src が/],
    ["production", productionNames, createHeaders("*"), right, /img-src が/],
    ["production", productionNames, createHeaders(production) + createHeaders(staging), right, /img-src が/],
    ["production", productionNames, "", right, /img-src が/],
    ["production", productionNames, createHeaders(production), [createScript(staging)], /JavaScript に/],
    ["staging", stagingNames, createHeaders(staging), [createScript(production)], /JavaScript に/],
    ["production", productionNames, createHeaders(production), [...right, createScript(staging)], /JavaScript に/],
    [
      "production",
      productionNames,
      createHeaders(production),
      [createScript(`${production}.example`)],
      /JavaScript に/,
    ],
    ["production", productionNames, createHeaders(production), [createScript(`${production}/`)], /JavaScript に/],
    ["production", productionNames, createHeaders(production), [createScript("https://lgiftm.app")], /JavaScript に/],
    ["production", productionNames, createHeaders(production), [], /JavaScript に/],
  ] as const) {
    const output = await build(mode, [...names]);
    const folder = join(output, "workers/0");
    await writeFile(
      join(folder, "worker.config.json"),
      JSON.stringify({ name: names[0], env: { VERSION, IMAGES }, assets: {} }),
    );
    await mkdir(join(folder, "assets/assets"), { recursive: true });
    await writeFile(join(folder, "assets/index.html"), "");
    await writeFile(join(folder, "assets/_headers"), headers);
    await Promise.all(scripts.map((script, i) => writeFile(join(folder, `assets/assets/${i}.js`), script)));
    const checking = checkBuild(output, names[0]);
    if (error === undefined) await checking;
    else await assert.rejects(checking, error, `${headers}${scripts.join()}`);
  }
});
