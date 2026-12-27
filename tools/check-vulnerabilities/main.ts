// 使っているパッケージとツールに、High 以上の脆弱性がないかをチェックする。外部の API に接続する。
//   node tools/check-vulnerabilities/main.ts                   対象ごとの件数と結果だけを表示する
//   node tools/check-vulnerabilities/main.ts --details         見つかった脆弱性も表示する。ログが公開される CI では使えない
//   node tools/check-vulnerabilities/main.ts --base <commit>   除外の変更が、commit からの変更の中で単独かもチェックする
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { checkVulnerabilities, isMixed } from "./check.ts";
import { EXCLUSIONS } from "./exclusions.ts";
import { readVersions } from "./versions.ts";

const ROOT = join(import.meta.dirname, "../..");
const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((path) => path !== "");

async function main(details: boolean, base: string | undefined): Promise<boolean> {
  const versions = readVersions(git("ls-files", "-z"), (path) => readFileSync(join(ROOT, path), "utf8"));
  const results = await checkVulnerabilities(versions, EXCLUSIONS, new Date(), {
    fetch,
    token: process.env["GITHUB_TOKEN"],
    wait: setTimeout,
  });
  for (const result of results) {
    console.log(`${result.status} ${result.name}`);
    if (details) for (const line of result.details) console.log(`  ${line}`);
  }
  const isSingle = base === undefined || !isMixed(git("diff", "--name-only", "-z", base, "HEAD"));
  if (!isSingle) console.log("対応が必要 除外の変更は、単独の PR にする");
  const isOk = isSingle && results.every(({ status }) => status === "成功");
  if (!isOk && !details) console.log("詳細は、手元で --details を付けて実行すると表示される");
  return isOk;
}

const { values } = parseArgs({ options: { details: { type: "boolean", default: false }, base: { type: "string" } } });
if (values.details && (process.env["CI"] || process.env["GITHUB_ACTIONS"])) {
  console.error("--details は CI では使えない");
  process.exitCode = 1;
} else {
  try {
    process.exitCode = (await main(values.details, values.base)) ? 0 : 1;
  } catch (error) {
    // 例外の内容に脆弱性の情報が含まれることがあるので、そのまま表示しない
    console.error(values.details ? error : "調べられなかった");
    process.exitCode = 1;
  }
}
