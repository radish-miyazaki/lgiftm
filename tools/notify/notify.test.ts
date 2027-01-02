// 外部には接続しない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { createApi } from "../check-vulnerabilities/api.ts";
import { describeCommit } from "./commit.ts";
import { send } from "./discord.ts";
import { deployed, type Deploy, mainMoved } from "./messages.ts";

const WEBHOOK = "https://discord.com/api/webhooks/1/secret-value";
const SHA = "a".repeat(40);
const BEFORE = "b".repeat(40);
const wait = async () => {};

async function post(statuses: (number | "切断")[], content = "本文", webhook: string | undefined = WEBHOOK) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const failure = await send(webhook, content, {
    wait,
    fetch: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      const status = statuses.shift();
      if (status === undefined) throw new Error("想定より多く送信した");
      if (status === "切断") throw new Error(`接続できない ${String(url)}`);
      return new Response(status === 204 ? null : `応答 ${WEBHOOK}`, { status });
    },
  }).then(
    () => undefined,
    (error: unknown) => String(error),
  );
  return { requests, failure };
}

test("メンションとリンクの展開を止めて送信する", async () => {
  const { requests, failure } = await post([200], "@everyone");
  assert.equal(failure, undefined);
  assert.deepEqual(requests, [
    { url: `${WEBHOOK}?wait=true`, body: { content: "@everyone", allowed_mentions: { parse: [] }, flags: 4 } },
  ]);
});

test("長い本文は、上限の 2,000 字に収める", async () => {
  const exact = await post([200], "あ".repeat(2_000));
  assert.equal(exact.requests[0]?.body["content"], "あ".repeat(2_000));
  const long = String((await post([200], "あ".repeat(2_001))).requests[0]?.body["content"]);
  assert.equal(long.length, 2_000);
  assert.match(long, /省略した）$/);
});

test("一時的な失敗は 3 回まで試す", async () => {
  assert.equal((await post([429, "切断", 200])).failure, undefined);
  const { requests, failure } = await post([500, 500, 500]);
  assert.equal(requests.length, 3);
  assert.match(failure ?? "", /HTTP 500/);
});

test("URL の誤りは、やり直さずに失敗にする", async () => {
  assert.equal((await post([404])).requests.length, 1);
  assert.match((await post([], "本文", "")).failure ?? "", /設定されていない/);
  assert.match((await post([], "本文", "https://example.com/secret-value")).failure ?? "", /Discord のものではない/);
});

test("エラーに Webhook の URL を含めない", async () => {
  const failures = [
    await post([404]),
    await post(["切断", "切断", "切断"]),
    await post([], "本文", "https://example.com/secret-value"),
  ];
  for (const { failure } of failures) {
    assert.ok(failure);
    assert.doesNotMatch(failure, /secret-value|https:/);
  }
});

function describe(answer: (url: string) => unknown) {
  const api = createApi({
    token: undefined,
    wait,
    fetch: async (url) => {
      const body = answer(String(url));
      return body === undefined ? new Response(null, { status: 403 }) : Response.json(body);
    },
  });
  return describeCommit(api, "o/r", BEFORE, SHA);
}
const merged = { number: 7, merged_at: "2026-12-27T00:00:00Z", merge_commit_sha: SHA };

test("PR の番号と、仕組みを変えたファイルを調べる", async () => {
  const files = [
    { filename: ".github/workflows/check.yml" },
    { filename: "server/src/a.ts", previous_filename: "tools/a.ts" },
    { filename: "client/tools/a.ts" },
    { filename: "cloudflare.config.ts" },
    { filename: "hosts.ts" },
    { filename: "mise.toml.md" },
  ];
  assert.deepEqual(await describe((url) => (url.includes("/pulls") ? [merged] : { files })), {
    sha: SHA,
    pull: 7,
    mechanisms: [".github/workflows/check.yml", "tools/a.ts", "cloudflare.config.ts", "hosts.ts"],
  });
});

test("merge した結果がこの commit ではない PR は数えない", async () => {
  const pulls = [
    { ...merged, merged_at: null },
    { ...merged, merge_commit_sha: BEFORE },
  ];
  assert.equal((await describe((url) => (url.includes("/pulls") ? pulls : { files: [] }))).pull, "なし");
});

test("調べられないときは、問題なしとして扱わない", async () => {
  assert.deepEqual(await describe(() => undefined), { sha: SHA, pull: undefined, mechanisms: undefined });
  const files = Array.from({ length: 300 }, (_, i) => ({ filename: `a${i}` }));
  assert.equal((await describe((url) => (url.includes("/pulls") ? [] : { files }))).mechanisms, undefined);
});

const commit = { sha: SHA, pull: 7, mechanisms: [] };
const deploy: Deploy = { place: "staging", result: "success", outcome: "deployed", run: "https://github.com/o/r/1" };
const text = (changes: Partial<Deploy>) => mainMoved("o/r", commit, { ...deploy, ...changes });

test("main の更新と、デプロイの結果を知らせる", () => {
  assert.equal(
    text({}),
    [
      `**main が更新された** [aaaaaaa](https://github.com/o/r/commit/${SHA})（[PR #7](https://github.com/o/r/pull/7)）`,
      "✅ staging にデプロイした（[実行の記録](https://github.com/o/r/1)）",
    ].join("\n"),
  );
});

test("PR を通っていない commit と、仕組みの変更を目立たせる", () => {
  const paths = Array.from({ length: 7 }, (_, i) => `tools/${i}.ts`);
  const message = mainMoved("o/r", { sha: SHA, pull: "なし", mechanisms: paths }, deploy);
  assert.match(message, /PR を通っていない/);
  assert.match(message, /仕組みを変更した: `tools\/0\.ts`.* ほか 2 個/);
  const unknown = mainMoved("o/r", { sha: SHA, pull: undefined, mechanisms: undefined }, deploy);
  assert.match(unknown, /PR を調べられなかった/);
  assert.match(unknown, /ファイルを調べられなかった/);
});

test("デプロイの失敗は、原因ごとに違う文面で知らせる", () => {
  const failures = [
    text({ result: "failure", outcome: "restore-failed" }),
    text({ result: "failure", outcome: "restored" }),
    text({ result: "failure", outcome: "unverified" }),
    text({ result: "failure", outcome: undefined }),
    text({ result: "skipped", outcome: undefined }),
    text({ result: "cancelled", outcome: undefined }),
  ];
  assert.equal(new Set(failures).size, failures.length);
  assert.match(failures[0]!, /戻せなかった。手で戻す必要がある/);
  for (const failure of failures) assert.doesNotMatch(failure, /✅/);
});

test("結果が食い違うか不明なときは、成功と知らせない", () => {
  assert.doesNotMatch(text({ result: "success", outcome: undefined }), /✅/);
  assert.doesNotMatch(text({ result: "failure", outcome: "deployed" }), /✅/);
  // 戻せなかったことは、job の結果によらず知らせる
  assert.match(text({ result: "cancelled", outcome: "restore-failed" }), /戻せなかった/);
  assert.match(
    text({ result: "failure", outcome: "unverified" }),
    /デプロイしたが、発行から削除までを確かめられなかった/,
  );
});

test("古い commit をデプロイしなかったことは、失敗と区別する", () => {
  assert.match(text({ outcome: "outdated" }), /main に新しい commit がある/);
});

test("手動で実行したデプロイは、main の更新と区別して知らせる", () => {
  assert.match(
    deployed("o/r", SHA, { ...deploy, place: "本番" }),
    /^\*\*本番のデプロイ（手動）\*\*.*\n✅ 本番にデプロイした/,
  );
  assert.match(deployed("o/r", SHA, deploy), /^\*\*staging のデプロイ（手動）\*\*.*\n✅ staging にデプロイした/);
});

test("設定が足りないときは、送信せずに失敗にする", () => {
  const run = (kind: string, env: Record<string, string>) =>
    spawnSync(process.execPath, [join(import.meta.dirname, "main.ts"), kind], { env, encoding: "utf8" });
  const env = { GITHUB_REPOSITORY: "o/r", GITHUB_SHA: SHA, GITHUB_RUN_ID: "1", DEPLOY_RESULT: "success" };
  const missing = run("production", env);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Webhook の URL が設定されていない/);
  assert.match(run("production", {}).stderr, /GITHUB_REPOSITORY/);
  assert.match(run("other", env).stderr, /どれかを指定する/);
});
