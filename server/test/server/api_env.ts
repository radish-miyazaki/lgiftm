// API の Worker と、渡す binding の代わりの値。
import { registerHooks } from "node:module";
import type { Database } from "../../build/dev/javascript/server/server/platform/d1.ts";
import type { Limiter } from "../../build/dev/javascript/server/server/platform/limiter.ts";
import type { Bucket } from "../../build/dev/javascript/server/server/platform/r2.ts";

// Node には cloudflare:workers がない
const ENTRYPOINT = "export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "cloudflare:workers"
      ? { url: `data:text/javascript,${encodeURIComponent(ENTRYPOINT)}`, shortCircuit: true }
      : next(specifier, context),
});
export const entrypoints = await import("../../build/dev/javascript/server/server/api_worker.ts");

export const ORIGIN = "https://screen.example";
export const REDIRECT_URI = `${ORIGIN}/api/auth/callback`;

const fail = () => {
  throw new Error("D1 につながらない");
};
export const BROKEN_DATABASE: Database = { prepare: () => ({ bind: fail }), batch: fail };

const refuse = async () => {
  throw new Error("bucket を使わないはずの要求");
};
const UNUSED_BUCKET: Bucket = { put: refuse, get: refuse, head: refuse, delete: refuse, list: refuse };

const LIMITER: Limiter = { limit: async () => ({ success: true }) };

export const createEnv = (database: Database) => ({
  VERSION: { id: "version-id", tag: "commit-sha", timestamp: "2026-12-27T00:00:00Z" },
  ORIGIN,
  IMAGE_ORIGIN: "https://images.screen.example",
  GITHUB_CLIENT_ID: "client-id",
  GITHUB_CLIENT_SECRET: "client-secret",
  DATABASE: database,
  LOGIN_LIMITER: LIMITER,
  UPLOADS: UNUSED_BUCKET,
  IMAGES: UNUSED_BUCKET,
  STOPPED: UNUSED_BUCKET,
});

// waitUntil は、呼んだ側が終わった後も続ける処理を受け取る
export function send(
  request: Request,
  env: ReturnType<typeof createEnv>,
  waitUntil: (promise: Promise<unknown>) => void = () => {},
): Promise<Response> {
  const context = { waitUntil, exports: {} };
  const { PublishStart, PublishFinish, UploadSteps, UploadRanges } = entrypoints;
  const exports = {
    PublishStart: Reflect.construct(PublishStart, [context, env]),
    PublishFinish: Reflect.construct(PublishFinish, [context, env]),
    UploadSteps: Reflect.construct(UploadSteps, [context, env]),
    UploadRanges: Reflect.construct(UploadRanges, [context, env]),
  };
  Object.assign(context.exports, exports);
  return entrypoints.default.fetch(request, env, { exports, waitUntil });
}
