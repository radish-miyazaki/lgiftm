import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "production" ? "lgiftm-api" : "lgiftm-api-staging",
    entrypoint: "./server/build/dev/javascript/server/server/worker.ts",
    compatibilityDate: "2026-12-16",
    // workers.dev の URL は、staging だけで使う
    workersDev: mode !== "production",
    previewUrls: false,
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
