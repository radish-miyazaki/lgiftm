// main に入った commit が、どの PR のものか、CI やデプロイの仕組みを変えているかを調べる。
import type { Api } from "../check-vulnerabilities/api.ts";

// undefined は、調べられなかったとき
export type Commit = { sha: string; pull: number | "なし" | undefined; mechanisms: string[] | undefined };

const MECHANISM =
  /^(?:\.github\/|tools\/|(?:mise\.(?:toml|lock)|package\.json|pnpm-workspace\.yaml|(?:cloudflare|vite)\.config\.ts|hosts\.ts)$)/;
// 比較の API が返すファイルは、300 個まで
const MAX_FILES = 300;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

// branch の commit に対応する PR も返ってくるので、merge した結果がこの commit である PR だけを選ぶ
async function findPull(api: Api, repository: string, sha: string): Promise<Commit["pull"]> {
  const pulls = await api.list(`repos/${repository}/commits/${sha}/pulls?per_page=100`);
  const merged = pulls.filter(isObject).find((pull) => pull["merged_at"] && pull["merge_commit_sha"] === sha);
  if (!merged) return "なし";
  return typeof merged["number"] === "number" ? merged["number"] : undefined;
}

async function findMechanisms(api: Api, repository: string, before: string, sha: string): Promise<string[]> {
  const compared = await api.get(`https://api.github.com/repos/${repository}/compare/${before}...${sha}`);
  const files = isObject(compared) ? compared["files"] : undefined;
  if (!Array.isArray(files) || files.length >= MAX_FILES) throw new Error("変更したファイルを全部は取得できない");
  const paths = files.filter(isObject).flatMap((file) => [file["filename"], file["previous_filename"]]);
  return [...new Set(paths.filter((path) => typeof path === "string" && MECHANISM.test(path)).map(String))];
}

// 調べられなくても、main の更新は知らせる
export async function describeCommit(api: Api, repository: string, before: string, sha: string): Promise<Commit> {
  const [pull, mechanisms] = await Promise.all([
    findPull(api, repository, sha).catch(() => undefined),
    findMechanisms(api, repository, before, sha).catch(() => undefined),
  ]);
  return { sha, pull, mechanisms };
}
