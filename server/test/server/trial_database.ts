// デプロイの確認のテストで使う、migration を適用した D1 と、その読み書き
import type { Query } from "../../../tools/deploy/trial-database.ts";
import { migrate } from "./backend.ts";

// デプロイの確認が、送り先として受け付ける Worker
export const WORKER = {
  mode: "staging",
  kind: "api",
  host: "staging.lgiftm.app",
  database: "8e0c2928-c313-4633-a3aa-872bf522f08f",
} as const;

export async function createTrialDatabase(database: Parameters<typeof migrate>[0]) {
  await migrate(database);
  const query: Query = async (statements) => {
    const results = await database.batch(
      statements.map(({ sql, params = [] }) => database.prepare(sql).bind(...params)),
    );
    return results.map((result) => result.results.map((row) => ({ ...Object(row) })));
  };
  const exec = async (sql: string) => (await query([{ sql }]))[0];
  // 1 日に 1 枚だけ発行できる
  await exec("INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 1, 1000)");
  return { createQuery: () => query, exec };
}
