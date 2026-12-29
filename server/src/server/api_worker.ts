// Cloudflare Workers の入口。何を返すかは api.gleam で決める
import { App$App } from "./account/login.mjs";
import { Environment$Environment, handle } from "./api.mjs";
import type { Database } from "./platform/d1.ts";
import { toResponse } from "./platform/http.ts";
import type { Limiter } from "./platform/limiter.ts";

type Env = {
  VERSION: WorkerVersionMetadata;
  // 画面の URL の、スキームとホスト名
  ORIGIN: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  DATABASE: Database;
  LOGIN_LIMITER: Limiter;
};

export default {
  async fetch(request: Request, env: Env) {
    const environment = Environment$Environment(
      env.VERSION.id,
      env.VERSION.tag,
      App$App(env.ORIGIN, env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET),
      env.DATABASE,
      env.LOGIN_LIMITER,
      (url, init) => fetch(url, init),
    );
    return toResponse(await handle(request, environment));
  },
} satisfies ExportedHandler<Env>;
