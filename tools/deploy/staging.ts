// 本番にデプロイする前に、同じ commit が staging で成功したかを、GitHub Actions の記録で確かめる。
import type { Api } from "../check-vulnerabilities/api.ts";

const WORKFLOW = "deploy.yml";
const JOB = "staging";
const PAGE = 100;

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("GitHub の応答の形が違う");
  return value as Fields;
}

// 全部を 1 ページで読めたときだけ返す
function readAll(value: unknown, key: string): Fields[] {
  const { [key]: items, total_count: count } = fields(value);
  if (!Array.isArray(items) || items.length !== count) throw new Error("GitHub の記録を全部は読み取れない");
  return items.map(fields);
}

export async function checkStaging(api: Api, repository: string, commit: string): Promise<string> {
  const root = `https://api.github.com/repos/${repository}`;
  // staging の job は、main に新しい commit があると、デプロイせずに成功で終わる。最新の commit なら、それは起きない
  if (fields(await api.get(`${root}/commits/main`))["sha"] !== commit) {
    throw new Error("main の最新の commit ではない");
  }
  const runs = readAll(
    await api.get(`${root}/actions/workflows/${WORKFLOW}/runs?head_sha=${commit}&per_page=${PAGE}`),
    "workflow_runs",
  ).filter(
    (run) =>
      run["path"] === `.github/workflows/${WORKFLOW}` &&
      run["head_sha"] === commit &&
      run["head_branch"] === "main" &&
      (run["event"] === "push" || run["event"] === "workflow_dispatch"),
  );
  // 前に成功していても、後の実行で失敗していれば進めない
  const start = (run: Fields) => Date.parse(String(run["run_started_at"]));
  const latest = runs.sort((a, b) => start(b) - start(a))[0];
  if (!latest) throw new Error("この commit を staging にデプロイした記録がない");
  if (latest["status"] !== "completed") throw new Error("staging へのデプロイが終わっていない");

  const jobs = readAll(
    await api.get(`${root}/actions/runs/${String(latest["id"])}/jobs?filter=latest&per_page=${PAGE}`),
    "jobs",
  ).filter(({ name }) => name === JOB);
  if (jobs.length !== 1) throw new Error("staging の job が 1 つに決まらない");
  if (jobs[0]!["head_sha"] !== commit || jobs[0]!["conclusion"] !== "success") {
    throw new Error("この commit の、staging への最後のデプロイが成功していない");
  }
  return `https://github.com/${repository}/actions/runs/${String(latest["id"])}`;
}
