// Discord に知らせる。workflow から呼ぶ。
//   node tools/notify/main.ts main         main の更新と、staging へのデプロイの結果
//   node tools/notify/main.ts staging      手動で実行した、staging へのデプロイの結果
//   node tools/notify/main.ts production   手動で実行した、本番へのデプロイの結果
import { setTimeout } from "node:timers/promises";
import { createApi } from "../check-vulnerabilities/api.ts";
import { describeCommit } from "./commit.ts";
import { send } from "./discord.ts";
import { type Deploy, deployed, mainMoved, OUTCOMES } from "./messages.ts";

function read(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} がない`);
  return value;
}

async function createMessage(kind: string | undefined): Promise<string> {
  const repository = read("GITHUB_REPOSITORY");
  const sha = read("GITHUB_SHA");
  const deploy = (place: Deploy["place"]): Deploy => ({
    place,
    result: read("DEPLOY_RESULT"),
    outcome: OUTCOMES.find((outcome) => outcome === process.env["DEPLOY_OUTCOME"]),
    run: `https://github.com/${repository}/actions/runs/${read("GITHUB_RUN_ID")}`,
  });
  if (kind === "production") return deployed(repository, sha, deploy("本番"));
  if (kind === "staging") return deployed(repository, sha, deploy("staging"));
  if (kind !== "main") throw new Error("main、staging、production のどれかを指定する");
  const api = createApi({ fetch, token: process.env["GITHUB_TOKEN"], wait: setTimeout });
  return mainMoved(repository, await describeCommit(api, repository, read("BEFORE"), sha), deploy("staging"));
}

try {
  await send(process.env["DISCORD_WEBHOOK_URL"], await createMessage(process.argv[2]), { fetch, wait: setTimeout });
  console.log("Discord に送信した");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Discord に送信できなかった");
  process.exitCode = 1;
}
