import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  build: { sourcemap: true },
  // 型は @cloudflare/workers-types を使う。生成にはローカルのポートが必要になる
  plugins: [cloudflare({ types: { generate: false } })],
});
