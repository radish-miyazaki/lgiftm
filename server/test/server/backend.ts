// D1 の SQL を試すデータベース。はじめは、メモリ上の SQLite を使う。
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { Database } from "../../build/dev/javascript/server/server/image_records.ts";

type Value = string | number;

class Statement {
  readonly sql: string;
  readonly values: Value[];
  constructor(sql: string, values: Value[] = []) {
    this.sql = sql;
    this.values = values;
  }
  bind(...values: Value[]) {
    return new Statement(this.sql, values);
  }
}

async function connect(): Promise<Database> {
  const sqlite = new DatabaseSync(":memory:");
  return {
    prepare: (sql) => new Statement(sql),
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => {
          assert.ok(statement instanceof Statement);
          return { results: sqlite.prepare(statement.sql).all(...statement.values) };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

// connect は、呼ぶたびに、別の空のデータベースを返す
export const backend = { connect };
