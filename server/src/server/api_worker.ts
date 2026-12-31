// Cloudflare Workers の入口。何を返すかは api.gleam で決める
import { WorkerEntrypoint } from "cloudflare:workers";
import { App$App } from "./account/login.mjs";
import { Environment$Environment, handle } from "./api.mjs";
import {
  abandon,
  clean_uploads,
  compare,
  finish_deleting,
  finish_group,
  run,
  Steps$Steps as CleanupSteps$Steps,
} from "./image/cleanup_steps.mjs";
import { buckets } from "./image/delete.mjs";
import { Destination$Destination } from "./image/publish_request.mjs";
import { finish, Steps$Steps, start } from "./image/publish_steps.mjs";
import { check, check_range, copy, Steps$Steps as UploadSteps$Steps } from "./image/upload.mjs";
import { seconds } from "./platform/clock.mjs";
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
  exports: { PublishStart: Pick<PublishStart, "start">; PublishFinish: Pick<PublishFinish, "finish"> };
  waitUntil(promise: Promise<unknown>): void;
};

type CleanupContext = {
  exports: { CleanupSteps: Pick<CleanupSteps, "compare" | "finishDeleting" | "abandon" | "cleanUploads"> };
};

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./api_worker.ts");
    }
  }
}

// ここから CleanupGroups までは、発行や片付けの途中で、別の実行として自分を呼ぶための入口。
// 名前を付けた export には URL がなく、fetch も持たないので、外からの要求は届かない。
// 発行を始めるときと終えるときは、呼んだ側が先に終わっても最後まで続けるように、waitUntil にも渡す
export class PublishStart extends WorkerEntrypoint<Env> {
  async start(input: string): Promise<string> {
    const output = start(this.env.DATABASE, input, seconds);
    this.ctx.waitUntil(output);
    return output;
  }
}

export class PublishFinish extends WorkerEntrypoint<Env> {
  async finish(input: string): Promise<string> {
    const { DATABASE, UPLOADS, IMAGES } = this.env;
    const { UploadSteps } = this.ctx.exports;
    const steps = UploadSteps$Steps(
      (input) => UploadSteps.check(input),
      (input) => UploadSteps.copy(input),
    );
    const output = finish(DATABASE, input, UPLOADS, IMAGES, steps, seconds);
    this.ctx.waitUntil(output);
    return output;
  }
}

export class UploadSteps extends WorkerEntrypoint<Env> {
  async check(input: string): Promise<string> {
    const { UploadRanges } = this.ctx.exports;
    return check(input, (input) => UploadRanges.check(input));
  }

  async copy(input: string): Promise<string> {
    return copy(this.env.UPLOADS, this.env.IMAGES, input);
  }
}

export class UploadRanges extends WorkerEntrypoint<Env> {
  async check(input: string): Promise<string> {
    return check_range(this.env.UPLOADS, input);
  }
}

// 片付けの途中で失敗した分は、次の回がやり直すので、waitUntil には渡さない
export class CleanupSteps extends WorkerEntrypoint<Env> {
  async compare(input: string): Promise<string> {
    return compare(this.env.DATABASE, this.env.STOPPED, input);
  }

  async finishDeleting(input: string): Promise<string> {
    const { CleanupGroups } = this.ctx.exports;
    return finish_deleting(this.env.DATABASE, input, (input) => CleanupGroups.finish(input));
  }

  async abandon(input: string): Promise<string> {
    return abandon(this.env.DATABASE, input);
  }

  async cleanUploads(input: string): Promise<string> {
    return clean_uploads(this.env.UPLOADS, input);
  }
}

export class CleanupGroups extends WorkerEntrypoint<Env> {
  async finish(input: string): Promise<string> {
    const { DATABASE, IMAGES, STOPPED, UPLOADS } = this.env;
    return finish_group(DATABASE, input, buckets(IMAGES, STOPPED, UPLOADS));
  }
}

export default {
  async fetch(request: Request, env: Env, context: Context) {
    const { PublishStart, PublishFinish } = context.exports;
    const steps = Steps$Steps(
      (input) => PublishStart.start(input),
      (input) => PublishFinish.finish(input),
    );
    const environment = Environment$Environment(
      env.VERSION.id,
      env.VERSION.tag,
      App$App(env.ORIGIN, env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
      env.DATABASE,
      env.LOGIN_LIMITER,
      (url, init) => fetch(url, init),
      Destination$Destination(env.UPLOADS, steps, env.IMAGE_ORIGIN),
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
  async scheduled(controller: ScheduledController, _env: Env, context: CleanupContext) {
    const { CleanupSteps } = context.exports;
    const steps = CleanupSteps$Steps(
      (input) => CleanupSteps.compare(input),
      (input) => CleanupSteps.finishDeleting(input),
      (input) => CleanupSteps.abandon(input),
      (input) => CleanupSteps.cleanUploads(input),
    );
    const scheduledSeconds = Math.floor(controller.scheduledTime / 1000);
    const isDone = await run(steps, scheduledSeconds);
    // Cloudflare の実行の記録で、失敗と分かるようにする
    if (!isDone) throw new Error("片付けが終わらなかった。理由は、この前のログにある");
  },
} satisfies ExportedHandler<Env>;
