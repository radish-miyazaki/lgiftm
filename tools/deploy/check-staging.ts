// 同じ commit の staging へのデプロイが成功していなければ、失敗する。本番の workflow から呼ぶ。
import { setTimeout } from "node:timers/promises";
import { createApi } from "../check-vulnerabilities/api.ts";
import { checkStaging } from "./staging.ts";

const { GITHUB_REPOSITORY: repository, GITHUB_SHA: commit, GITHUB_TOKEN: token } = process.env;
try {
  if (!repository || !commit) throw new Error("環境変数 GITHUB_REPOSITORY か GITHUB_SHA がない");
  const run = await checkStaging(createApi({ fetch, token, wait: setTimeout }), repository, commit);
  console.log(`staging へのデプロイが成功している: ${run}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "staging の結果を確かめられない");
  process.exitCode = 1;
}
