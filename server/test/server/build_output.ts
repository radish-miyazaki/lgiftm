// cf build の結果を、Miniflare で動かす。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";

const OUTPUT = join(import.meta.dirname, "../../../.cloudflare/output/v1/workers/default");

export function start(): Miniflare {
  const config = JSON.parse(readFileSync(join(OUTPUT, "worker.config.json"), "utf8"));
  const contents = readFileSync(join(OUTPUT, "bundle/index.js"), "utf8");
  return new Miniflare({
    workers: [
      {
        config: {
          ...config,
          manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents } } },
          assets: { ...config.assets, directory: join(OUTPUT, "assets"), hasUserWorker: true },
        },
      },
    ],
  });
}
