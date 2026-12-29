import type { List } from "../../gleam.mjs";
import {
  type Batch$,
  Batch$Failed,
  Batch$Rows,
  type Statement$,
  Statement$Statement$sql,
  Statement$Statement$values,
  type Value$,
  Value$Integer$0,
  Value$isText,
  Value$Text$0,
} from "./d1.mjs";

type Statement = { bind(...values: (string | number)[]): Statement };
// D1Database のうち、使うものだけ
export type Database = {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<{ results: Record<string, unknown>[] }[]>;
};

const toValue = (value: Value$) => (Value$isText(value) ? Value$Text$0(value) : Value$Integer$0(value));

export async function run(database: Database, statements: List<Statement$>): Promise<Batch$> {
  try {
    const results = await database.batch(
      [...statements].map((statement) =>
        database
          .prepare(Statement$Statement$sql(statement))
          .bind(...[...Statement$Statement$values(statement)].map(toValue)),
      ),
    );
    return Batch$Rows(JSON.stringify(results.map((result) => result.results)));
  } catch (error) {
    // stack には内部のパスが入るので、渡さない
    return Batch$Failed(String(error));
  }
}
