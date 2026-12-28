// Cloudflare Workers の入口。何を返すかは api.gleam で決める
import { handle, route } from "./api.mjs";

type Env = { VERSION: WorkerVersionMetadata };

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export default {
  fetch(request, env) {
    return handle(
      route(request.method, new URL(request.url).pathname),
      () => Response.json({ id: env.VERSION.id, commit: env.VERSION.tag }, { headers: HEADERS }),
      () => new Response(null, { status: 404, headers: HEADERS }),
    );
  },
} satisfies ExportedHandler<Env>;
