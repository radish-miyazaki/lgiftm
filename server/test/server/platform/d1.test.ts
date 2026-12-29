// 1 つの取引としての実行と、行の読み方。
import assert from "node:assert/strict";
import { test } from "node:test";
import * as decode from "../../../build/dev/javascript/gleam_stdlib/gleam/dynamic/decode.mjs";
import { Result$Error$0, Result$isOk, Result$Ok$0 } from "../../../build/dev/javascript/server/gleam.mjs";
import {
  batch,
  BatchError$BatchFailed$reason,
  BatchError$isBatchFailed,
  BatchError$isUnexpectedRows,
  Statement$Statement,
  type Value$,
  Value$Integer,
  Value$Text,
} from "../../../build/dev/javascript/server/server/platform/d1.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import { backend } from "../backend.ts";
import { listOf } from "./list.ts";

const statement = (sql: string, ...values: Value$[]) => Statement$Statement(sql, listOf(...values));
const insert = (id: number, name: string) =>
  statement("INSERT INTO items (id, name) VALUES (?1, ?2)", Value$Integer(id), Value$Text(name));
const names = decode.list(decode.at(listOf("name"), decode.string));
const selectNames = statement("SELECT name FROM items ORDER BY id");

async function connect(): Promise<Database> {
  const database = await backend.connect();
  const created = await batch(
    database,
    listOf(statement("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT")),
    decode.success(undefined),
  );
  assert.ok(Result$isOk(created));
  return database;
}

async function readNames(database: Database): Promise<string[]> {
  const result = await batch(database, listOf(selectNames), decode.at(listOf(0), names));
  assert.ok(Result$isOk(result));
  return [...Result$Ok$0(result)!];
}

test("文を順に実行し、文ごとの行を、文の順に渡す", async () => {
  const database = await connect();
  const result = await batch(
    database,
    listOf(insert(2, "二'\"\n"), insert(1, ""), selectNames),
    decode.at(listOf(2), names),
  );
  assert.ok(Result$isOk(result));
  assert.deepEqual([...Result$Ok$0(result)!], ["", "二'\"\n"]);
});

test("Integer は数として、Text は文字として渡す", async () => {
  const types = statement("SELECT typeof(?1) AS name UNION ALL SELECT typeof(?2)", Value$Integer(1), Value$Text("1"));
  const result = await batch(await connect(), listOf(types), decode.at(listOf(0), names));
  assert.ok(Result$isOk(result));
  // JavaScript の数は、整数でも real になる
  assert.deepEqual([...Result$Ok$0(result)!], ["real", "text"]);
});

test("1 つの文が失敗したら、全部を取り消し、理由を返す", async () => {
  const database = await connect();
  const result = await batch(database, listOf(insert(1, "一"), insert(1, "二")), decode.success(undefined));
  assert.ok(!Result$isOk(result));
  const error = Result$Error$0(result)!;
  assert.ok(BatchError$isBatchFailed(error));
  const reason = BatchError$BatchFailed$reason(error);
  assert.match(reason, /UNIQUE constraint failed: items\.id/);
  // stack を含まない
  assert.doesNotMatch(reason, /\n/);
  assert.deepEqual(await readNames(database), []);
});

test("行の形が違えば、UnexpectedRows を返し、書いた行は残す", async () => {
  const database = await connect();
  const result = await batch(
    database,
    listOf(insert(1, "一"), statement("SELECT id AS name FROM items")),
    decode.at(listOf(1), names),
  );
  assert.ok(!Result$isOk(result));
  assert.ok(BatchError$isUnexpectedRows(Result$Error$0(result)!));
  assert.deepEqual(await readNames(database), ["一"]);
});
