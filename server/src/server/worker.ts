// Cloudflare Workers の入口。何を返すかは api.gleam で決める
import { Reply$isVersion, route } from "./api.mjs";

type Env = { VERSION: WorkerVersionMetadata };

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

export default {
  fetch(request, env) {
    const reply = route(request.method, new URL(request.url).pathname);
    if (!Reply$isVersion(reply)) return new Response(null, { status: 404, headers: HEADERS });
    const { id, tag } = env.VERSION;
    return Response.json({ id, commit: tag }, { headers: HEADERS });
  },
} satisfies ExportedHandler<Env>;
