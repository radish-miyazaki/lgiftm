import type { Commit } from "./commit.ts";

// デプロイのスクリプトが返す結果
export const OUTCOMES = ["deployed", "outdated", "unverified", "restored", "restore-failed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

// result は、GitHub Actions の job の結果。outcome は、スクリプトが結果を返す前に止まったら undefined
export type Deploy = { place: "staging" | "本番"; result: string; outcome: Outcome | undefined; run: string };

const MAX_PATHS = 5;

function describeDeploy({ place, result, outcome }: Deploy): string {
  const name = place === "staging" ? "staging " : place;
  if (outcome === "restore-failed") {
    return `🚨 **${name}を前のバージョンに戻せなかった。手で戻す必要がある**`;
  }
  if (outcome === "restored") return `❌ ${name}の確認に失敗したので、前のバージョンに戻した`;
  if (outcome === "unverified") {
    return `⚠️ ${name}にデプロイしたが、発行から削除までを確かめられなかった。理由はログにある`;
  }
  if (result === "success" && outcome === "deployed") return `✅ ${name}にデプロイした`;
  if (result === "success" && outcome === "outdated")
    return `${name}にはデプロイしていない（main に新しい commit がある）`;
  if (result === "skipped") return `❌ ${name}にはデプロイしていない（その前のチェックが成功しなかった）`;
  if (result === "cancelled") return `⚠️ ${name}へのデプロイが途中で止まった。いまのバージョンを確かめる`;
  return `❌ ${name}へのデプロイに失敗した`;
}

function describePull(repository: string, { sha, pull }: Commit): string {
  const commit = `[${sha.slice(0, 7)}](https://github.com/${repository}/commit/${sha})`;
  if (pull === undefined) return `${commit}（PR を調べられなかった）`;
  if (pull === "なし") return `${commit}\n⚠️ **PR を通っていない**`;
  return `${commit}（[PR #${pull}](https://github.com/${repository}/pull/${pull})）`;
}

function describeMechanisms(paths: string[] | undefined): string[] {
  if (paths === undefined) return ["⚠️ 変更したファイルを調べられなかった"];
  if (paths.length === 0) return [];
  const rest = paths.length > MAX_PATHS ? ` ほか ${paths.length - MAX_PATHS} 個` : "";
  const shown = paths.slice(0, MAX_PATHS).map((path) => `\`${path.replaceAll("`", "")}\``);
  return [`⚠️ CI やデプロイの仕組みを変更した: ${shown.join("、")}${rest}`];
}

export function mainMoved(repository: string, commit: Commit, deploy: Deploy): string {
  return [
    `**main が更新された** ${describePull(repository, commit)}`,
    ...describeMechanisms(commit.mechanisms),
    `${describeDeploy(deploy)}（[実行の記録](${deploy.run})）`,
  ].join("\n");
}

// main の更新ではなく、手動で実行したデプロイ
export function deployed(repository: string, sha: string, deploy: Deploy): string {
  const commit = `[${sha.slice(0, 7)}](https://github.com/${repository}/commit/${sha})`;
  const place = deploy.place === "staging" ? "staging " : deploy.place;
  return `**${place}のデプロイ（手動）** ${commit}\n${describeDeploy(deploy)}（[実行の記録](${deploy.run})）`;
}
