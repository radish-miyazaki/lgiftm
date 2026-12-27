// 外部には接続しない。
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkStaging } from "./staging.ts";

const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const ROOT = "https://api.github.com/repos/o/r";

const run = (changes: object = {}) => ({
  id: 1,
  path: ".github/workflows/deploy.yml",
  head_sha: COMMIT,
  head_branch: "main",
  event: "push",
  status: "completed",
  conclusion: "success",
  run_started_at: "2026-12-27T14:00:00Z",
  ...changes,
});
const job = (changes: object = {}) => ({ name: "staging", head_sha: COMMIT, conclusion: "success", ...changes });

// jobs は、実行の ID ごとの job
async function check({
  main = COMMIT,
  runs = [run()],
  jobs = { 1: [job()] },
  extra = 0,
}: {
  main?: string;
  runs?: object[];
  jobs?: Record<number, object[]>;
  // 読み取れなかった件数
  extra?: number;
}) {
  const get = async (url: string) => {
    if (url === `${ROOT}/commits/main`) return { sha: main };
    if (url === `${ROOT}/actions/workflows/deploy.yml/runs?head_sha=${COMMIT}&per_page=100`) {
      return { total_count: runs.length + extra, workflow_runs: runs };
    }
    const id = Number(/\/actions\/runs\/(\d+)\/jobs\?filter=latest&per_page=100$/.exec(url)?.[1]);
    const found = jobs[id];
    return found && { total_count: found.length, jobs: found };
  };
  return checkStaging({ get, list: () => Promise.reject(new Error("使わない")) }, "o/r", COMMIT).catch(String);
}

test("同じ commit の staging が成功していれば、その実行を返す", async () => {
  const others = [job({ name: "check / check" }), job(), job({ name: "notify", conclusion: "failure" })];
  assert.equal(await check({ jobs: { 1: others } }), "https://github.com/o/r/actions/runs/1");
});

test("main の最新の commit でなければ失敗にする", async () => {
  assert.match(await check({ main: OTHER }), /最新の commit ではない/);
});

test("別の workflow、commit、branch、起動の実行を、staging の成功と取り違えない", async () => {
  for (const changes of [
    { path: ".github/workflows/other.yml" },
    { head_sha: OTHER },
    { head_branch: "other" },
    { event: "pull_request" },
  ]) {
    assert.match(await check({ runs: [run(changes)] }), /記録がない/, JSON.stringify(changes));
  }
  assert.match(await check({ runs: [] }), /記録がない/);
});

test("名前の似た job や、同じ名前の複数の job を、staging の成功と取り違えない", async () => {
  for (const jobs of [[], [job({ name: "other / staging" })], [job({ name: "Staging" })], [job(), job()]]) {
    assert.match(await check({ jobs: { 1: jobs } }), /1 つに決まらない/);
  }
});

test("job が成功していなければ、実行全体が成功でも失敗にする", async () => {
  for (const conclusion of ["failure", "cancelled", "skipped", null]) {
    assert.match(await check({ jobs: { 1: [job({ conclusion })] } }), /成功していない/);
  }
  assert.match(await check({ jobs: { 1: [job({ head_sha: OTHER })] } }), /成功していない/);
});

test("最後の実行だけを見る", async () => {
  const older = run({ id: 1 });
  const newer = run({ id: 2, run_started_at: "2026-12-27T15:00:00Z" });
  const failed = [job({ conclusion: "failure" })];
  for (const runs of [
    [older, newer],
    [newer, older],
  ]) {
    assert.match(await check({ runs, jobs: { 1: [job()], 2: failed } }), /成功していない/);
    assert.match(await check({ runs, jobs: { 1: failed, 2: [job()] } }), /runs\/2$/);
  }
  const running = run({ id: 2, status: "in_progress", run_started_at: "2026-12-27T15:00:00Z" });
  assert.match(await check({ runs: [older, running] }), /終わっていない/);
});

test("記録を全部は読み取れなければ失敗にする", async () => {
  assert.match(await check({ extra: 1 }), /全部は読み取れない/);
  assert.match(await check({ jobs: {} }), /形が違う/);
});
