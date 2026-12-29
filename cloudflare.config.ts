import { bindings, defineConfig, triggers } from "cf/config";
import { PRODUCTION, STAGING } from "./hosts.ts";

const chooseHosts = (mode: string | undefined) => (mode === "production" ? PRODUCTION : STAGING);

export default defineConfig(({ mode }) => ({
  worker: {
    name: mode === "production" ? "lgiftm-api" : "lgiftm-api-staging",
    entrypoint: "./server/build/dev/javascript/server/server/api_worker.ts",
    compatibilityDate: "2026-12-16",
    // 割り当てたホスト名だけで応答する
    workersDev: false,
    previewUrls: false,
    // Cloudflare の画面の値と比べるためだけに書く。違いがあると、画面で設定か secret を変えた後のデプロイが止まる。
    // デプロイでは送られないので、変えるときは、Cloudflare の画面か API でも変える。書かない項目は、cf の既定値になる
    observability: { enabled: true, issues: {} },
    // Worker を呼ぶのは /api/ の下だけ。ほかの GET には、ファイルがなくても、Worker を呼ばずに index.html を返す
    assets: { runWorkerFirst: ["/api/*"], notFoundHandling: "single-page-application" },
    // 1 時間ごとの片付け。デプロイでは送られないので、変えるときは、Cloudflare の画面でも変える
    triggers: mode === "production" ? [] : [triggers.scheduled({ schedule: "0 * * * *" })],
    env: {
      VERSION: bindings.versionMetadata(),
      ORIGIN: bindings.text(`https://${chooseHosts(mode).screen}`),
      IMAGE_ORIGIN: bindings.text(`https://${chooseHosts(mode).image}`),
      // GitHub の OAuth App の Client ID。前が本番、後ろが staging の値。空のままでは、デプロイの前のチェックで止まる
      GITHUB_CLIENT_ID: bindings.text(mode === "production" ? "" : "Ov23liByMYkUZXWftd4z"),
      // 値は、Cloudflare の画面で入れる
      GITHUB_CLIENT_SECRET: bindings.secret(),
      LOGIN_LIMITER: bindings.rateLimit({
        // 回数を数える場所の番号。staging のログインを本番の回数に足さないように、2 つに分ける
        namespace: mode === "production" ? "1002" : "1001",
        // period は秒
        simple: { limit: 10, period: 60 },
      }),
      ...(mode === "production"
        ? {}
        : {
            // lgiftm-staging
            DATABASE: bindings.d1({ id: "8e0c2928-c313-4633-a3aa-872bf522f08f" }),
            // 検査前の画像
            UPLOADS: bindings.r2({ name: "lgiftm-uploads-staging" }),
            IMAGES: bindings.r2({ name: "lgiftm-images-staging" }),
            // 運営者が止めた画像と、片付けが前回動いた日時
            STOPPED: bindings.r2({ name: "lgiftm-stopped-staging" }),
          }),
    },
  },
}));
