// Cloudflare Workers の入口。何を返すかは api.gleam で決める
import { handle, route } from "./api.mjs";
import { measure } from "./measure.ts";

// IMAGES は staging だけにある
type Env = { VERSION: WorkerVersionMetadata; IMAGES?: R2Bucket };

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

// 測る入口の合言葉の SHA-256
const MEASURE_KEY_SHA256 = "6d33954736a8101910d1d3f4df44577dd9ed933af49f45009a045def505ea41d";

export default {
  fetch(request, env) {
    return handle<Response | Promise<Response>>(
      route(request.method, new URL(request.url).pathname),
      () => Response.json({ id: env.VERSION.id, commit: env.VERSION.tag }, { headers: HEADERS }),
      (path) => measure(request, path, env.IMAGES, MEASURE_KEY_SHA256),
      () => new Response(null, { status: 404, headers: HEADERS }),
    );
  },
} satisfies ExportedHandler<Env>;
