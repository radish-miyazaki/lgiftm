import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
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

export default defineConfig({
  build: { sourcemap: true },
  // 型は @cloudflare/workers-types を使う。生成にはローカルのポートが必要になる
  plugins: [cloudflare({ types: { generate: false } }), writeHeaders],
});
