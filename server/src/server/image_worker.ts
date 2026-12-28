// 画像のホスト名で動く Worker の入口。画像を返すほかは、何もしない
import { type Bucket, serveImage } from "./image_storage.ts";

type Env = { IMAGES: Bucket; VERSION: WorkerVersionMetadata };

export default {
  async fetch(request, env) {
    const response = await serveImage(request, env.IMAGES);
    // デプロイの後に、期待したバージョンが応答したかを、404 の応答で確かめる
    response.headers.set("x-version", env.VERSION.id);
    return response;
  },
} satisfies ExportedHandler<Env>;
