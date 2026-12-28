// GIF の保存と配信にかかる CPU 時間を測る入口。測り終えたら消す
import { Result$isOk } from "../gleam.mjs";
import { type Bucket, serveImage, storeGif } from "./image_storage.ts";
import { handle, route } from "./measure.mjs";
import { type Parts, type TrialBucket, trials } from "./measure_trials.ts";

type MeasureBucket = Bucket & TrialBucket & { delete(key: string): Promise<void> };

const empty = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });

async function hasKey(request: Request, sha256: string): Promise<boolean> {
  const key = request.headers.get("x-measure-key");
  if (!key) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return new Uint8Array(digest).toHex() === sha256;
}

// ヘッダーの合言葉の SHA-256 が合わなければ、bucket に触らず、自分も呼ばない
export async function measure(
  request: Request,
  path: string,
  bucket: MeasureBucket | undefined,
  parts: Parts,
  sha256: string,
): Promise<Response> {
  if (!bucket || !(await hasKey(request, sha256))) return empty(404);
  try {
    return await handle<Promise<Response>>(
      route(request.method, path),
      async (id) => empty(Result$isOk(await storeGif(request, bucket, id)) ? 204 : 400),
      async (name, id) => {
        const run = trials.get(name);
        if (!run) return empty(404);
        return empty((await run({ request, bucket, parts, id })) ? 204 : 400);
      },
      async (key) => {
        await bucket.delete(key);
        return empty(204);
      },
      () => {
        const url = new URL(request.url);
        url.pathname = path;
        return serveImage(new Request(url, request), bucket);
      },
      async () => empty(404),
    );
  } catch (error) {
    console.error("測る入口の処理に失敗した", error);
    return empty(503);
  }
}
