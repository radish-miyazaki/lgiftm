// 週 1 回のお知らせ。何もなくても送り、届かなければ止まっていると分かるようにする。
// まだ対応していない脆弱性が入るので、Discord だけに送り、ログには出さない。
import type { Api, Options } from "../check-vulnerabilities/api.ts";
import { checkVulnerabilities } from "../check-vulnerabilities/check.ts";
import type { Exclusion } from "../check-vulnerabilities/judge.ts";
import type { readVersions } from "../check-vulnerabilities/versions.ts";
import { checkReleases } from "./releases.ts";

const HOUR = 3_600_000;
// 毎日のチェックは、混んでいると数時間遅れることがある
const MAX_HOURS = 36;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export async function describeDaily(repository: string, api: Api, today: Date): Promise<string> {
  const name = "毎日の脆弱性のチェック";
  const path = `https://api.github.com/repos/${repository}/actions/workflows/vulnerabilities.yml/runs`;
  const found = await api.get(`${path}?event=schedule&per_page=1`).catch(() => undefined);
  if (!isObject(found) || !Array.isArray(found["workflow_runs"])) return `⚠️ ${name}: 実行の記録を調べられなかった`;
  const latest: unknown = found["workflow_runs"][0];
  if (!isObject(latest)) return `⚠️ ${name}: 一度も実行していない`;
  const date = new Date(String(latest["created_at"]));
  const time = date.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "short" });
  const isStopped = !(today.getTime() - date.getTime() < MAX_HOURS * HOUR);
  const conclusion = latest["conclusion"];
  const result = conclusion === "success" ? "成功" : conclusion === null ? "実行中" : "失敗";
  const mark = isStopped || result === "失敗" ? "⚠️ " : "";
  return `${mark}${name}: 最後の実行は ${time}（${result}）${isStopped ? "。止まっている" : ""}`;
}

function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [`${title}: なし`] : [`${title}:`, ...lines.map((line) => `- ${line}`)];
}

export async function createWeekly(
  repository: string,
  versions: ReturnType<typeof readVersions>,
  exclusions: Exclusion[],
  today: Date,
  api: Api,
  options: Options,
): Promise<string> {
  const [daily, results, releases] = await Promise.all([
    describeDaily(repository, api, today),
    checkVulnerabilities(versions, exclusions, today, options),
    checkReleases(versions.targets, api, today),
  ]);
  const problems = results.filter(({ status }) => status !== "成功");
  return [
    "**週 1 回のお知らせ**",
    daily,
    ...problems.map(({ name, status }) => `⚠️ ${name}: ${status}`),
    ...section(
      "見つかった脆弱性",
      // 調べられなかったものの details は、脆弱性ではなくエラーの内容
      results.flatMap(({ status, details }) => (status === "調べられなかった" ? [] : details)),
    ),
    ...section("新しいバージョン（公開から 7 日以上）", releases),
  ].join("\n");
}
