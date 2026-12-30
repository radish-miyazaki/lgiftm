// 結合テストで、Miniflare の D1 に渡した文が、途中で GC されないようにする。
import type { Database } from "../../build/dev/javascript/server/server/platform/d1.ts";

const held = new Set<unknown>();

// Miniflare は、Node の側で文が GC されると、batch がまだ文を読んでいなくても、workerd の側の文を消す。
// 消えた文を読むと batch が失敗するので、応答が返るまで、文を参照し続ける。
// https://github.com/cloudflare/workers-sdk/issues/16230 を直した Miniflare に上げたら、holdStatements は要らなくなる
export function holdStatements(database: Database): Database {
  return {
    prepare: (sql) => database.prepare(sql),
    async batch(statements) {
      held.add(statements);
      try {
        return await database.batch(statements);
      } finally {
        held.delete(statements);
      }
    },
  };
}
