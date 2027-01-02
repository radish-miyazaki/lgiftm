// 新しいバージョンを 0% でデプロイして確かめてから 100% にする。確かめられなければ、前のバージョンに戻す。
import type { Outcome } from "../notify/messages.ts";
import type { Trial } from "./trial.ts";

export type Share = { id: string; percentage: number };

// バージョンを切り替えても変わらない設定。undefined は、応答に項目がないことを表す
export type Settings = {
  workersDev: boolean | undefined;
  previews: boolean | undefined;
  logs: Record<string, unknown>;
};

// Cloudflare を呼ぶ操作。テストでは差し替える
export type Cloudflare = {
  // 100% でデプロイしているバージョン
  current: () => Promise<string>;
  settings: () => Promise<Settings>;
  // D1 をいまの状態に戻すときに使う値
  bookmark: (database: string) => Promise<string>;
  // まだ適用していない migration の名前
  pending: (database: string) => Promise<string[]>;
  migrate: (database: string) => Promise<void>;
  upload: (commit: string) => Promise<string>;
  place: (shares: Share[]) => Promise<void>;
};

export type Options = {
  commit: string;
  // Worker が使う D1 の ID
  database: string | undefined;
  cloudflare: Cloudflare;
  // 指定したバージョンが応答するまで待つ。direct のときは、割合に関係なくそのバージョンを呼ぶ
  confirm: (expected: { id: string; commit?: string }, how: "direct" | "public") => Promise<void>;
  // 割合に関係なく、指定したバージョンから公開中の画像を 1 枚読む。画像を返さない Worker にはない
  confirmImage: ((id: string) => Promise<void>) | undefined;
  // 100% にした後に、発行から削除までを試す。staging の API の Worker のほかにはない
  trial: Trial | undefined;
  log: (message: string) => void;
};

// ここに書いた結果だけを成功にし、結果の種類が増えても、確かめていない commit を本番に進めない
export const isSuccess = (outcome: Outcome): boolean => outcome === "deployed" || outcome === "outdated";

const describe = (error: unknown): string => (error instanceof Error ? error.message : "原因が分からない");

// workers.dev と Preview URLs からは、Worker を開けないようにしておく
async function checkSettings(cloudflare: Cloudflare, log: Options["log"]): Promise<void> {
  const { workersDev, previews, logs } = await cloudflare.settings();
  for (const [name, isEnabled] of [
    ["workers.dev", workersDev],
    ["Preview URLs", previews],
  ] as const) {
    if (isEnabled === undefined) throw new Error(`cf の応答に、${name} の設定がない`);
    if (isEnabled) throw new Error(`${name} が有効になっている`);
  }
  log(`設定を確かめた。ログの設定: ${JSON.stringify(logs)}`);
}

// 前のバージョンでも動く変更だけをチェックで通しているので、前のバージョンに戻すときも、適用した migration は戻さない
async function migrate(cloudflare: Cloudflare, database: string, log: Options["log"]): Promise<void> {
  log(`D1 の復元地点: ${await cloudflare.bookmark(database)}`);
  const names = await cloudflare.pending(database);
  if (names.length === 0) return;
  log(`適用する migration: ${names.join("、")}`);
  await cloudflare.migrate(database);
  // cf は、適用しなかったときも成功で終わることがある
  if ((await cloudflare.pending(database)).length > 0) throw new Error("適用していない migration が残っている");
}

export async function deploy(options: Options): Promise<Outcome> {
  const { database, cloudflare, trial, log } = options;
  log("デプロイを始める");
  const previous = await cloudflare.current();
  log(`いまのバージョン: ${previous}`);
  // ここから upload までの失敗では、いまのバージョンが動き続ける
  await checkSettings(cloudflare, log);
  if (database) await migrate(cloudflare, database, log);
  if (!trial) return release(options, previous);
  const readiness = await trial.prepare();
  // 前回の残りの片付けは、準備の中で済んでいる
  if (readiness === "unverified") {
    const outcome = await release({ ...options, trial: undefined }, previous);
    return outcome === "deployed" ? "unverified" : outcome;
  }
  try {
    if (readiness === "failed") throw new Error("発行を試す準備ができないので、デプロイしない");
    return await release(options, previous);
  } finally {
    // 前のバージョンに戻すのを待たせないように、最後に片付ける
    await trial.clean();
  }
}

// アップロードし、確かめながら 100% にする。previous は、いまのバージョン
async function release(
  { commit, cloudflare, confirm, confirmImage, trial, log }: Options,
  previous: string,
): Promise<Outcome> {
  const id = await cloudflare.upload(commit);
  log(`アップロードしたバージョン: ${id}`);

  try {
    await cloudflare.place([
      { id: previous, percentage: 100 },
      { id, percentage: 0 },
    ]);
    await confirm({ id, commit }, "direct");
    log("バージョンを確かめた");
    // 画像が消えていても戻せるように、前のバージョンに戻した後には読まない
    if (confirmImage) {
      await confirmImage(id);
      log("公開中の画像を読んだ");
    }
    log("0% で確かめた");
    await cloudflare.place([{ id, percentage: 100 }]);
    // デプロイで設定が変わっていないかを見る
    await checkSettings(cloudflare, log);
    await confirm({ id, commit }, "public");
    log("100% で確かめた");
    const result = await trial?.run(id);
    if (result === "failed") throw new Error("発行から削除までを確かめられない");
    return result === "unverified" ? "unverified" : "deployed";
  } catch (error) {
    // デプロイの命令が失敗しても、反映されていることがあるので、必ず戻す
    log(`失敗したので、前のバージョンに戻す: ${describe(error)}`);
  }

  try {
    await cloudflare.place([{ id: previous, percentage: 100 }]);
    await confirm({ id: previous }, "public");
    log("前のバージョンに戻した");
    return "restored";
  } catch (error) {
    log(`前のバージョンに戻せなかった。手で戻す必要がある: ${describe(error)}`);
    return "restore-failed";
  }
}

// 順にデプロイし、できなかったところで止める。前の Worker は、新しいバージョンのまま残す。
// 途中で main が進んでも、片方だけが古くならないように、始めたら全部をデプロイする
export async function deployAll(
  workers: Options[],
  { isLatest, log }: { isLatest: () => Promise<boolean>; log: Options["log"] },
): Promise<Outcome> {
  if (!(await isLatest())) {
    log("main に新しい commit があるので、デプロイしない");
    return "outdated";
  }
  let outcome: Outcome = "deployed";
  for (const options of workers) {
    outcome = await deploy(options);
    if (outcome !== "deployed") break;
  }
  return outcome;
}
