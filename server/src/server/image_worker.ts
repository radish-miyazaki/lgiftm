// 画像のホスト名で動く Worker の入口。画像を返すほかは、何もしない
import { serve } from "./delivery.mjs";
import type { ReadOnlyBucket } from "./platform/r2.ts";

type Env = { IMAGES: ReadOnlyBucket; VERSION: WorkerVersionMetadata };

export default {
  async fetch(request, env) {
    const response = await serve(request, env.IMAGES);
    // デプロイの後に、期待したバージョンが応答したかを、404 の応答で確かめる
    response.headers.set("x-version", env.VERSION.id);
    return response;
  },
} satisfies ExportedHandler<Env>;
