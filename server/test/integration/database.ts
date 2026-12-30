// データベースを使うテストを、SQLite の代わりに Miniflare の D1 で動かす。
import { after } from "node:test";
import { Miniflare } from "miniflare";
import { backend } from "../server/backend.ts";
import { holdStatements } from "../server/held_statements.ts";

const names = Array.from({ length: 300 }, (_, index) => `DB${index}`);
const miniflare = new Miniflare({
  workers: [
    {
      config: {
        name: "test",
        compatibilityDate: "2026-12-16",
        manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: "export default {}" } } },
        env: Object.fromEntries(names.map((name) => [name, { type: "d1", id: name }])),
      },
    },
  ],
});
after(() => miniflare.dispose());

const unused = names.values();
backend.connect = async () => {
  const { value } = unused.next();
  if (value === undefined) throw new Error("データベースが足りない。names を増やす");
  return holdStatements(await miniflare.getD1Database(value));
};

await import("../server/image/cleanup.test.ts");
await import("../server/image/delete.test.ts");
await import("../server/image/last_run.test.ts");
await import("../server/image/list.test.ts");
await import("../server/image/publish.test.ts");
await import("../server/image_records.test.ts");
await import("../server/platform/d1.test.ts");
await import("../server/session.test.ts");
