// Discord に知らせる。workflow から呼ぶ。
//   node tools/notify/main.ts main         main の更新と、staging へのデプロイの結果
//   node tools/notify/main.ts staging      手動で実行した、staging へのデプロイの結果
//   node tools/notify/main.ts production   手動で実行した、本番へのデプロイの結果
//   node tools/notify/main.ts weekly       週 1 回のお知らせ
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { createApi } from "../check-vulnerabilities/api.ts";
import { EXCLUSIONS } from "../check-vulnerabilities/exclusions.ts";
import { readVersions } from "../check-vulnerabilities/versions.ts";
import { describeCommit } from "./commit.ts";
import { send } from "./discord.ts";
import { type Deploy, deployed, mainMoved, OUTCOMES } from "./messages.ts";
import { createWeekly } from "./weekly.ts";

const ROOT = join(import.meta.dirname, "../..");

function read(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} がない`);
  return value;
}

async function createMessage(kind: string | undefined): Promise<string> {
  const repository = read("GITHUB_REPOSITORY");
  const options = { fetch, token: process.env["GITHUB_TOKEN"], wait: setTimeout };
  if (kind === "weekly") {
    const paths = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0");
    const versions = readVersions(paths, (path) => readFileSync(join(ROOT, path), "utf8"));
    // 例外の内容に脆弱性の情報が含まれることがあるので、そのまま表示しない
    return createWeekly(repository, versions, EXCLUSIONS, new Date(), createApi(options), options).catch(() => {
      throw new Error("週 1 回のお知らせを作れなかった");
    });
  }
  const sha = read("GITHUB_SHA");
  const deploy = (place: Deploy["place"]): Deploy => ({
    place,
    result: read("DEPLOY_RESULT"),
    outcome: OUTCOMES.find((outcome) => outcome === process.env["DEPLOY_OUTCOME"]),
    run: `https://github.com/${repository}/actions/runs/${read("GITHUB_RUN_ID")}`,
  });
  if (kind === "production") return deployed(repository, sha, deploy("本番"));
  if (kind === "staging") return deployed(repository, sha, deploy("staging"));
  if (kind !== "main") throw new Error("main、staging、production、weekly のどれかを指定する");
  const api = createApi(options);
  return mainMoved(repository, await describeCommit(api, repository, read("BEFORE"), sha), deploy("staging"));
}

try {
  await send(process.env["DISCORD_WEBHOOK_URL"], await createMessage(process.argv[2]), { fetch, wait: setTimeout });
  console.log("Discord に送信した");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Discord に送信できなかった");
  process.exitCode = 1;
}
