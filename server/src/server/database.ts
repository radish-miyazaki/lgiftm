export type Value = string | number;
export type Row = Record<string, unknown>;
type Statement = { bind(...values: Value[]): Statement };
// D1Database のうち、使うものだけ
export type Database = {
  prepare(sql: string): Statement;
  // 1 つの取引として実行し、失敗したら全部を取り消す
  batch(statements: Statement[]): Promise<{ results: Row[] }[]>;
};

export async function run(database: Database, sql: string, ...values: Value[]): Promise<Row[]> {
  const [result] = await database.batch([database.prepare(sql).bind(...values)]);
  return result?.results ?? [];
}
