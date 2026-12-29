import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "production" ? "lgiftm-api" : "lgiftm-api-staging",
    entrypoint: "./server/build/dev/javascript/server/server/worker.ts",
    compatibilityDate: "2026-12-16",
    // 割り当てたホスト名だけで応答する
    workersDev: false,
    previewUrls: false,
    // Cloudflare の画面の値と比べるためだけに書く。違いがあると、画面で設定か secret を変えた後のデプロイが止まる。
    // デプロイでは送られないので、変えるときは、Cloudflare の画面か API でも変える。書かない項目は、cf の既定値になる
    observability: { enabled: true, issues: {} },
    // Worker を呼ぶのは /api/ の下だけ。ほかの GET には、ファイルがなくても、Worker を呼ばずに index.html を返す
    assets: { runWorkerFirst: ["/api/*"], notFoundHandling: "single-page-application" },
    env: {
      VERSION: bindings.versionMetadata(),
      ...(mode === "production"
        ? {}
        : {
            // lgiftm-staging
            DATABASE: bindings.d1({ id: "8e0c2928-c313-4633-a3aa-872bf522f08f" }),
            IMAGES: bindings.r2({ name: "lgiftm-images-staging" }),
          }),
    },
  },
}));
