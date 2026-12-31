// 外部には接続しない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApi } from "../check-vulnerabilities/api.ts";
import { checkReleases, findNewer } from "./releases.ts";
import { createWeekly, describeDaily } from "./weekly.ts";

const TODAY = new Date("2026-12-27T23:00:00Z");
const OLD = "2026-12-01T00:00:00Z";
const wait = async () => {};

// URL の先頭が一致した応答を返す。なければ 404 にする
function options(responses: Record<string, unknown>) {
  return {
    token: undefined,
    wait,
    fetch: async (url: string | URL | Request) => {
      const key = Object.keys(responses).find((prefix) => String(url).startsWith(prefix));
      return key === undefined ? new Response(null, { status: 404 }) : Response.json(responses[key]);
    },
  };
}

test("公開から 7 日以上の、いまより新しい安定版だけを選ぶ", () => {
  const release = (version: string, date = OLD) => ({ version, date });
  const newer = (...others: ReturnType<typeof release>[]) => findNewer("1.9.0", [release("1.9.0"), ...others], TODAY);
  assert.deepEqual(newer(release("1.8.9")), []);
  assert.deepEqual(newer(release("1.10.0"), release("1.9.1")), ["1.10.0"]);
  assert.deepEqual(newer(release("1.10.0"), release("2.0.0"), release("3.0.0")), ["1.10.0", "3.0.0"]);
  assert.deepEqual(newer(release("2.0.0-rc.1")), []);
  assert.deepEqual(newer(release("1.9.1", "2026-12-20T23:00:00Z")), ["1.9.1"]);
  assert.deepEqual(newer(release("1.9.1", "2026-12-20T23:00:01Z"), release("1.9.2", "undefined")), []);
  assert.throws(() => findNewer("1.9.0", [release("2.0.0")], TODAY), /一覧にない/);
});

test("配布元ごとの形から、新しいバージョンを読み取る", async () => {
  const github = (prefix: string, versions: string[]) => [
    ...versions.map((version) => ({ tag_name: prefix + version, published_at: OLD, draft: false, prerelease: false })),
    { tag_name: `${prefix}99.0`, published_at: OLD, draft: false, prerelease: true },
  ];
  const api = createApi(
    options({
      "https://nodejs.org/dist/index.json": [
        { version: "v26.2.0", date: "2026-12-10" },
        { version: "v26.1.0", date: "2026-12-01" },
      ],
      "https://registry.npmjs.org/pnpm": {
        versions: { "12.0.0": {}, "12.1.0": {}, "12.2.0": { deprecated: "使わない" } },
        time: { "12.0.0": OLD, "12.1.0": OLD, "12.2.0": OLD },
      },
      "https://api.github.com/repos/erlang/otp/releases": github("OTP-", ["29.2", "29.2.1"]),
      "https://api.github.com/repos/gleam-lang/gleam/releases": github("v", ["1.19.2"]),
      "https://hex.pm/api/packages/gleam_stdlib": {
        releases: ["1.0.0", "1.1.0", "1.2.0"].map((version) => ({ version, inserted_at: OLD })),
        retirements: { "1.2.0": {} },
      },
    }),
  );
  const lines = await checkReleases(
    [
      { label: "Node", name: "node", version: "26.1.0" },
      { label: "pnpm", name: "pnpm", version: "12.0.0" },
      { label: "Erlang", name: "erlang", version: "29.2" },
      { label: "Gleam", name: "gleam", version: "1.19.2" },
      { label: "Hex", name: "gleam_stdlib", version: "1.0.0" },
      { label: "mise", name: "mise", version: "2026.12.17" },
      { label: "npm", name: "vite", version: "1.0.0" },
    ],
    api,
    TODAY,
  );
  assert.deepEqual(lines, [
    "node 26.1.0 → 26.2.0",
    "pnpm 12.0.0 → 12.1.0",
    "erlang 29.2 → 29.2.1",
    "gleam_stdlib 1.0.0 → 1.1.0",
    "⚠️ mise を調べられなかった（応答の形が違う）",
  ]);
});

test("毎日のチェックの最後の実行を知らせ、止まっていれば警告する", async () => {
  const daily = (response?: unknown) =>
    describeDaily(
      "o/r",
      createApi(options(response === undefined ? {} : { "https://api.github.com/": response })),
      TODAY,
    );
  const run = (created_at: string, conclusion: string | null) => daily({ workflow_runs: [{ created_at, conclusion }] });
  assert.equal(
    await run("2026-12-27T22:25:00Z", "success"),
    "毎日の脆弱性のチェック: 最後の実行は 2026/12/28 7:25（成功）",
  );
  assert.match(await run("2026-12-27T22:25:00Z", null), /^毎日.*（実行中）$/);
  assert.match(await run("2026-12-27T22:25:00Z", "failure"), /^⚠️ .*（失敗）$/);
  assert.match(await run("2026-12-26T10:00:00Z", "success"), /^⚠️ .*止まっている$/);
  assert.match(await daily({ workflow_runs: [] }), /一度も実行していない/);
  assert.match(await daily({}), /調べられなかった/);
  assert.match(await daily(), /調べられなかった/);
});

test("調べられないものがあっても、お知らせを作る", async () => {
  const none = options({});
  const text = await createWeekly("o/r", { targets: [], unread: [] }, [], TODAY, createApi(none), none);
  assert.match(text, /^\*\*週 1 回のお知らせ\*\*\n⚠️ 毎日/);
  assert.match(text, /⚠️ npm（0 件）: 調べられなかった/);
  assert.match(text, /見つかった脆弱性: なし/);
  assert.match(text, /新しいバージョン（公開から 7 日以上）: なし$/);
});

test("渡した除外の書き方が違えば、お知らせに入れる", async () => {
  const none = options({});
  const exclusions = [{ id: "CVE-2000-1111", expires: "2000/01/31" }];
  const text = await createWeekly("o/r", { targets: [], unread: [] }, exclusions, TODAY, createApi(none), none);
  assert.match(text, /⚠️ 除外（1 件）: 対応が必要/);
  assert.match(text, /- CVE-2000-1111: ID か期限の書き方が違う/);
});

// 別のプロセスで、fetch を差し替えて main.ts を実行する。sent.json は、Discord に送った内容
const FAKE_FETCH = `
import { writeFileSync } from "node:fs";
const record = (id, severity) => ({ id, database_specific: { severity } });
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://discord.com/")) {
    writeFileSync(process.env.SENT, init.body);
    return new Response("CVE-2000-1111", { status: Number(process.env.DISCORD_STATUS) });
  }
  if (String(url) !== "https://api.osv.dev/v1/query") return new Response("CVE-2000-1111", { status: 403 });
  return Response.json({ vulns: [record("CVE-2000-1111", "HIGH"), record("CVE-2000-2222", "LOW")] });
};`;

test("脆弱性の内容は Discord だけに送り、公開されるログ、エラー、summary には出さない", async () => {
  for (const [discordStatus, exitCode] of [
    [200, 0],
    [404, 1],
  ] as const) {
    const directory = await mkdtemp(join(tmpdir(), "weekly-"));
    const file = (name: string) => join(directory, name);
    const outputs = ["GITHUB_STEP_SUMMARY", "GITHUB_OUTPUT", "GITHUB_ENV"];
    for (const name of outputs) await writeFile(file(name), "");
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [
        "--disable-warning=ExperimentalWarning",
        `--import=data:text/javascript,${encodeURIComponent(FAKE_FETCH)}`,
        join(import.meta.dirname, "main.ts"),
        "weekly",
      ],
      {
        env: {
          PATH: process.env["PATH"],
          GITHUB_ACTIONS: "true",
          GITHUB_REPOSITORY: "o/r",
          DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1/secret-value",
          DISCORD_STATUS: String(discordStatus),
          SENT: file("sent.json"),
          ...Object.fromEntries(outputs.map((name) => [name, file(name)])),
        },
        encoding: "utf8",
      },
    );
    assert.equal(status, exitCode);
    // Discord には届いているので、内容がないことの確認が空振りしていない
    const sent = await readFile(file("sent.json"), "utf8");
    assert.match(sent, /CVE-2000-1111/);
    assert.match(sent, /CVE-2000-2222/);
    // 表示はこの 1 行だけ
    assert.equal(stdout, exitCode === 0 ? "Discord に送信した\n" : "");
    assert.equal(stderr, exitCode === 0 ? "" : "Discord に送信できなかった（HTTP 404）\n");
    for (const name of outputs) assert.equal(await readFile(file(name), "utf8"), "");
    assert.deepEqual((await readdir(directory)).sort(), [...outputs, "sent.json"].sort());
  }
});
