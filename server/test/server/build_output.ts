// cf build の結果を、Miniflare で動かす。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Miniflare } from "miniflare";

const OUTPUT = join(import.meta.dirname, "../../../.cloudflare/output/v1/workers");

// folders は、Worker ごとのフォルダ。画面と API の Worker は「default」になる。
// 2 つ以上を渡すと、同じ名前の bucket を一緒に使い、dispatchFetch は最初の Worker に届く
export function start(...folders: string[]): Miniflare {
  return new Miniflare({ workers: (folders.length > 0 ? folders : ["default"]).map(readWorker) });
}

function readWorker(folder: string) {
  const output = join(OUTPUT, folder);
  const config = JSON.parse(readFileSync(join(output, "worker.config.json"), "utf8"));
  const contents = readFileSync(join(output, "bundle/index.js"), "utf8");
  return {
    config: {
      ...config,
      manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents } } },
      ...(config.assets && {
        assets: { ...config.assets, directory: join(output, "assets"), hasUserWorker: true },
      }),
    },
  };
}
