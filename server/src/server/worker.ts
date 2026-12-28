// Cloudflare Workers の入口。何を返すかは api.gleam で決める
import { WorkerEntrypoint } from "cloudflare:workers";
import { handle, route } from "./api.mjs";
import { measure } from "./measure.ts";
import { checkPart, copy, type Parts, spin } from "./measure_trials.ts";

// IMAGES は staging だけにある
type Env = { VERSION: WorkerVersionMetadata; IMAGES?: R2Bucket };
type Context = { exports: { MeasureParts: Parts } };

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

// 測る入口の合言葉の SHA-256
const MEASURE_KEY_SHA256 = "6d33954736a8101910d1d3f4df44577dd9ed933af49f45009a045def505ea41d";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./worker.ts");
    }
  }
}

// 測る入口が、自分を呼ぶための入口。測り終えたら消す。
// 名前を付けた export には URL がなく、fetch も持たないので、外からの要求は届かない
export class MeasureParts extends WorkerEntrypoint<Env> implements Parts {
  get #bucket(): R2Bucket {
    if (!this.env.IMAGES) throw new Error("bucket がない");
    return this.env.IMAGES;
  }

  async checkPart(input: Parameters<Parts["checkPart"]>[0]) {
    return checkPart(this.#bucket, input);
  }

  async copy(from: string, to: string, etag: string) {
    return copy(this.#bucket, from, to, etag);
  }

  async spin() {
    return spin();
  }
}

export default {
  fetch(request, env, ctx: Context) {
    return handle<Response | Promise<Response>>(
      route(request.method, new URL(request.url).pathname),
      () => Response.json({ id: env.VERSION.id, commit: env.VERSION.tag }, { headers: HEADERS }),
      (path) => measure(request, path, env.IMAGES, ctx.exports.MeasureParts, MEASURE_KEY_SHA256),
      () => new Response(null, { status: 404, headers: HEADERS }),
    );
  },
} satisfies ExportedHandler<Env>;
