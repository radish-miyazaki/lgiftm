import { cloudflare, type PluginConfig } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

// 静的アセットの応答に付けるヘッダー。Worker が作る応答には付かない
const HEADERS = `/*
  Content-Security-Policy: ${CONTENT_SECURITY_POLICY}
  Referrer-Policy: same-origin
  Strict-Transport-Security: max-age=31536000
  X-Content-Type-Options: nosniff
`;

const writeHeaders: Plugin = {
  name: "write-headers",
  applyToEnvironment: ({ name }) => name === "client",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "_headers", source: HEADERS });
  },
};

// 画像のホスト名で動く Worker。画面と API の Worker の設定は、cloudflare.config.ts にある
const imageWorker: PluginConfig["auxiliaryWorkers"] = [
  {
    config: ({ entryWorkerConfig }) => ({
      name: "lgiftm-img-staging",
      entrypoint: "./server/build/dev/javascript/server/server/image_worker.ts",
      compatibilityDate: entryWorkerConfig.compatibilityDate,
      workersDev: false,
      previewUrls: false,
      observability: entryWorkerConfig.observability,
      env: { VERSION: { type: "version-metadata" }, IMAGES: { type: "r2", name: "lgiftm-images-staging" } },
    }),
  },
];

export default defineConfig(({ mode }) => ({
  build: { sourcemap: true },
  plugins: [
    cloudflare({
      // 型は @cloudflare/workers-types を使う。生成にはローカルのポートが必要になる
      types: { generate: false },
      // 本番の bucket はまだないので、staging だけでビルドする
      auxiliaryWorkers: mode === "production" ? [] : imageWorker,
    }),
    writeHeaders,
  ],
}));
