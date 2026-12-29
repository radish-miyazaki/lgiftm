// D1 の SQL を試すデータベース。はじめは、メモリ上の SQLite を使う。
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Database } from "../../build/dev/javascript/server/server/platform/d1.ts";

type Value = string | number;

const MIGRATIONS = join(import.meta.dirname, "../../migrations");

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

export async function migrate(database: Database): Promise<void> {
  for (const name of readdirSync(MIGRATIONS).sort()) {
    // D1 は、1 回に 1 つの文だけを受け取る
    const statements = readFileSync(join(MIGRATIONS, name), "utf8").split(/;\n/);
    await database.batch(statements.filter((sql) => sql.trim() !== "").map((sql) => database.prepare(sql)));
  }
}
