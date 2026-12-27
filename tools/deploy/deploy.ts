// 新しいバージョンを 0% でデプロイして確かめてから 100% にする。確かめられなければ、前のバージョンに戻す。
import type { Outcome } from "../notify/messages.ts";

export type Share = { id: string; percentage: number };

// Cloudflare を呼ぶ操作。テストでは差し替える
export type Cloudflare = {
  // 100% でデプロイしているバージョン
  current: () => Promise<string>;
  upload: (commit: string) => Promise<string>;
  place: (shares: Share[]) => Promise<void>;
};

export type Options = {
  commit: string;
  cloudflare: Cloudflare;
  // 指定したバージョンが応答するまで待つ。direct のときは、割合に関係なくそのバージョンを呼ぶ
  confirm: (expected: { id: string; commit?: string }, how: "direct" | "public") => Promise<void>;
  isLatest: () => Promise<boolean>;
  log: (message: string) => void;
};

const describe = (error: unknown): string => (error instanceof Error ? error.message : "原因が分からない");

export async function deploy({ commit, cloudflare, confirm, isLatest, log }: Options): Promise<Outcome> {
  if (!(await isLatest())) {
    log("main に新しい commit があるので、デプロイしない");
    return "outdated";
  }
  const previous = await cloudflare.current();
  log(`いまのバージョン: ${previous}`);
  // ここまでの失敗では、デプロイは何も変わっていない
  const id = await cloudflare.upload(commit);
  log(`アップロードしたバージョン: ${id}`);

  try {
    await cloudflare.place([
      { id: previous, percentage: 100 },
      { id, percentage: 0 },
    ]);
    await confirm({ id, commit }, "direct");
    log("0% で確かめた");
    await cloudflare.place([{ id, percentage: 100 }]);
    await confirm({ id, commit }, "public");
    log("100% で確かめた");
    return "deployed";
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
