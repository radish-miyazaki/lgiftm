// 画面で作った Worker に、最初の 1 回だけデプロイする。staging で成功したら、このファイルを消す。
// 画面での設定と違うので、cf は --force を付けないと中断する。--force は、ほかの変更も上書きするので、2 回目からは使わない。
import { parse, readUploaded, type Run } from "./cf.ts";
import type { Options } from "./deploy.ts";

const PAGE = 100;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export async function deployFirst(
  worker: string,
  run: Run,
  { commit, confirm, isLatest, log }: Omit<Options, "cloudflare">,
): Promise<"deployed" | "outdated"> {
  if (!(await isLatest())) {
    log("main に新しい commit があるので、デプロイしない");
    return "outdated";
  }
  const listed = await run(["workers", "versions", "list", "--worker", worker, "--per-page", String(PAGE)]);
  const versions = listed.code === 0 ? parse(listed.stdout) : undefined;
  // 全部のバージョンを読み取れたときだけ進める
  if (!Array.isArray(versions) || versions.length === 0 || versions.length >= PAGE || !versions.every(isObject)) {
    throw new Error("バージョンの一覧を読み取れない");
  }
  const hasTag = versions.some(({ annotations }) => isObject(annotations) && annotations["workers/tag"]);
  if (hasTag) throw new Error("このリポジトリからデプロイしたことがあるので、最初のデプロイは使えない");

  const result = await run(["deploy", "--prebuilt", "--force", "--worker", worker, "--tag", commit]);
  if (result.code !== 0) throw new Error("最初のデプロイに失敗した");
  const id = readUploaded(result.uploaded, "deploy");
  await confirm({ id, commit }, "public");
  log(`最初のデプロイを確かめた: ${id}`);
  return "deployed";
}
