import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "production" ? "lgiftm-api" : "lgiftm-api-staging",
    entrypoint: "./server/build/dev/javascript/server/server/worker.ts",
    compatibilityDate: "2026-12-16",
    // workers.dev の URL は、staging だけで使う
    workersDev: mode !== "production",
    previewUrls: false,
    env: {
      VERSION: bindings.versionMetadata(),
      ...(mode === "production" ? {} : { IMAGES: bindings.r2({ name: "lgiftm-images-staging" }) }),
    },
  },
}));
