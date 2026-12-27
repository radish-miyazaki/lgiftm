import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "staging" ? "lgiftm-api-staging" : "lgiftm-api",
    entrypoint: "./server/build/dev/javascript/server/server/worker.ts",
    compatibilityDate: "2026-12-16",
    // workers.dev の URL は、staging だけで使う
    workersDev: mode === "staging",
    previewUrls: false,
    env: { VERSION: bindings.versionMetadata() },
  },
}));
