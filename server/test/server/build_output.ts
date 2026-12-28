// cf build の結果を、Miniflare で動かす。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";

const OUTPUT = join(import.meta.dirname, "../../../.cloudflare/output/v1/workers");

// folder は、Worker ごとのフォルダ。画面と API の Worker は「default」になる
export function start(folder = "default"): Miniflare {
  const output = join(OUTPUT, folder);
  const config = JSON.parse(readFileSync(join(output, "worker.config.json"), "utf8"));
  const contents = readFileSync(join(output, "bundle/index.js"), "utf8");
  return new Miniflare({
    workers: [
      {
        config: {
          ...config,
          manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents } } },
          ...(config.assets && {
            assets: { ...config.assets, directory: join(output, "assets"), hasUserWorker: true },
          }),
        },
      },
    ],
  });
}
