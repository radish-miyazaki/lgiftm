// Cloudflare Workers の入口。何を返すかは api.gleam で決める
import { WorkerEntrypoint } from "cloudflare:workers";
import { App$App } from "./account/login.mjs";
import { Environment$Environment, handle } from "./api.mjs";
import { run } from "./image/cleanup.mjs";
import { buckets } from "./image/delete.mjs";
import { Destination$Destination } from "./image/publish_request.mjs";
import { check_range, copy, Steps$Steps } from "./image/upload.mjs";
import type { Database } from "./platform/d1.ts";
import { toResponse } from "./platform/http.ts";
import type { Limiter } from "./platform/limiter.ts";
import type { Bucket } from "./platform/r2.ts";

type Env = {
  VERSION: WorkerVersionMetadata;
  // 画面と画像の URL の、スキームとホスト名
  ORIGIN: string;
  IMAGE_ORIGIN: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  DATABASE: Database;
  LOGIN_LIMITER: Limiter;
  // 検査前の画像を置く bucket
  UPLOADS: Bucket;
  IMAGES: Bucket;
  // 運営者が止めた画像と、片付けが前回動いた日時を置く bucket
  STOPPED: Bucket;
};
type Context = {
  exports: { UploadSteps: Pick<UploadSteps, "checkRange" | "copy"> };
  waitUntil(promise: Promise<unknown>): void;
};

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./api_worker.ts");
    }
  }
}

// 発行の途中で、別の実行として自分を呼ぶための入口。
// 名前を付けた export には URL がなく、fetch も持たないので、外からの要求は届かない
export class UploadSteps extends WorkerEntrypoint<Env> {
  async checkRange(input: string): Promise<string> {
    return check_range(this.env.UPLOADS, input);
  }

  async copy(input: string): Promise<string> {
    return copy(this.env.UPLOADS, this.env.IMAGES, input);
  }
}

export default {
  async fetch(request: Request, env: Env, context: Context) {
    const { UploadSteps } = context.exports;
    const steps = Steps$Steps(
      (input) => UploadSteps.checkRange(input),
      (input) => UploadSteps.copy(input),
    );
    const environment = Environment$Environment(
      env.VERSION.id,
      env.VERSION.tag,
      App$App(env.ORIGIN, env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
      env.DATABASE,
      env.LOGIN_LIMITER,
      (url, init) => fetch(url, init),
      Destination$Destination(env.UPLOADS, env.IMAGES, steps, env.IMAGE_ORIGIN),
      buckets(env.IMAGES, env.STOPPED, env.UPLOADS),
    );
    const reply = handle(request, environment);
    // 応答を受け取る前に接続が切れても、発行なら、終えるか、同じ番号で送り直せるようにするまで、
    // 削除なら、3 つの bucket に試し終えるまで続ける
    context.waitUntil(reply);
    return toResponse(await reply);
  },

  // Cloudflare に登録した Cron から呼ばれる。
  // 1 時間たったかを秒で比べるので、呼ばれた時刻の早い遅いで変わらないように、予定の時刻を渡す
  async scheduled(controller, env) {
    const scheduledSeconds = Math.floor(controller.scheduledTime / 1000);
    const isDone = await run(env.DATABASE, env.IMAGES, env.STOPPED, env.UPLOADS, scheduledSeconds);
    // Cloudflare の実行の記録で、失敗と分かるようにする
    if (!isDone) throw new Error("片付けが終わらなかった。理由は、この前のログにある");
  },
} satisfies ExportedHandler<Env>;
