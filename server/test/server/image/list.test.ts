// 一覧の SQL が返す画像と、続きの読み方を確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { to_string } from "../../../build/dev/javascript/core/core/image_id.mjs";
import { to_name } from "../../../build/dev/javascript/core/core/phrase.mjs";
import {
  type Option$,
  Option$isSome,
  Option$None,
  Option$Some,
  Option$Some$0,
} from "../../../build/dev/javascript/gleam_stdlib/gleam/option.mjs";
import { Result$Error, Result$isOk, Result$Ok$0 } from "../../../build/dev/javascript/server/gleam.mjs";
import {
  type Cursor$,
  cursor_to_string,
  list,
  ListError$UnexpectedImage,
  parse_cursor,
} from "../../../build/dev/javascript/server/server/image/list.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import { backend, migrate } from "../backend.ts";

const ACCOUNT = 7;
const OTHER = 8;
const PAGE_SIZE = 20;

type Row = { id: string; account: number; state: string; publishedAt: number | null; phrase?: string };

const toId = (name: string) => name.padStart(26, "0");

async function create(rows: Row[]) {
  const database = await backend.connect();
  await migrate(database);
  const insert = ({ id, account, state, publishedAt, phrase = "lgtm" }: Row) =>
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
     VALUES ('${id}', ${account}, '${id}', '${phrase}', 1, '${state}', 0, ${publishedAt})`;
  const exec = (...statements: string[]) => database.batch(statements.map((sql) => database.prepare(sql)));
  await exec(`INSERT INTO accounts (id) VALUES (${ACCOUNT}), (${OTHER})`, ...rows.map(insert));

  // after は、前のページが返した、続きの文字列
  async function read(after?: string, connection = database) {
    let cursor: Option$<Cursor$> = Option$None();
    if (after !== undefined) {
      const parsed = parse_cursor(after);
      assert.ok(Result$isOk(parsed));
      cursor = Option$Some(Result$Ok$0(parsed)!);
    }
    const listed = await list(connection, ACCOUNT, cursor);
    assert.ok(Result$isOk(listed));
    const { images, next } = Result$Ok$0(listed)!;
    return {
      images: [...images].map(({ id, phrase, published_at, is_stopped }) => ({
        ...{ id: to_string(id), phrase: to_name(phrase), publishedAt: published_at, isStopped: is_stopped },
      })),
      next: Option$isSome(next) ? cursor_to_string(Option$Some$0(next)) : undefined,
    };
  }
  async function readIds(after?: string) {
    const ids: string[] = [];
    let next = after;
    do {
      const page = await read(next);
      ids.push(...page.images.map((image) => image.id));
      assert.ok(page.next === undefined || page.images.length === PAGE_SIZE);
      next = page.next;
    } while (next !== undefined);
    return ids;
  }
  return { database, exec, read, readIds };
}

// 日時は 5 種類だけなので、同じ日時の画像がページの境目をまたぐ
const createRows = (count: number, account: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: toId(`${account}x${(index * 7919) % 1000}`),
    account,
    state: "published",
    publishedAt: 100 + ((index * 31) % 5),
  }));
const newestFirst = (rows: Row[]) =>
  rows.toSorted((a, b) => b.publishedAt! - a.publishedAt! || (a.id < b.id ? 1 : -1)).map((row) => row.id);

test("本人の画像だけを新しい順に返し、同じ日時の画像も、抜けず、重ならない", async () => {
  const mine = createRows(95, ACCOUNT);
  const { readIds } = await create([...mine, ...createRows(95, OTHER)]);
  assert.deepEqual(await readIds(), newestFirst(mine));
});

test("20 枚ちょうどなら続きはなく、21 枚なら続きがある", async () => {
  for (const [count, expected] of [
    [0, [0]],
    [20, [20]],
    [21, [20, 1]],
  ] as const) {
    const { read } = await create(createRows(count, ACCOUNT));
    const first = await read();
    const pages = [first.images.length];
    if (first.next !== undefined) pages.push((await read(first.next)).images.length);
    assert.deepEqual(pages, expected);
  }
});

test("発行の途中と、削除を始めた画像は出さず、運営者が止めた画像は停止中とする", async () => {
  const { read } = await create([
    { id: toId("1"), account: ACCOUNT, state: "preparing", publishedAt: null },
    { id: toId("2"), account: ACCOUNT, state: "deleting", publishedAt: 102 },
    { id: toId("3"), account: ACCOUNT, state: "deleting", publishedAt: null },
    { id: toId("4"), account: ACCOUNT, state: "published", publishedAt: 104, phrase: "ship-it" },
    { id: toId("5"), account: ACCOUNT, state: "stopping", publishedAt: 105 },
    { id: toId("6"), account: ACCOUNT, state: "stopped", publishedAt: 106 },
    { id: toId("7"), account: ACCOUNT, state: "resuming", publishedAt: 107 },
  ]);
  assert.deepEqual(await read(), {
    images: [
      { id: toId("7"), phrase: "lgtm", publishedAt: 107, isStopped: true },
      { id: toId("6"), phrase: "lgtm", publishedAt: 106, isStopped: true },
      { id: toId("5"), phrase: "lgtm", publishedAt: 105, isStopped: true },
      { id: toId("4"), phrase: "ship-it", publishedAt: 104, isStopped: false },
    ],
    next: undefined,
  });
});

test("ページを読む間に画像が増えるか、目印の画像が消えても、残りの画像は抜けず、重ならない", async () => {
  const rows = createRows(50, ACCOUNT);
  const { exec, read, readIds } = await create(rows);
  const first = await read();
  const last = first.images.at(-1)!.id;
  await exec(
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
     VALUES ('${toId("new")}', ${ACCOUNT}, 'new', 'lgtm', 1, 'published', 0, 200)`,
    `DELETE FROM images WHERE id = '${last}'`,
  );
  assert.deepEqual(await readIds(first.next), newestFirst(rows).slice(PAGE_SIZE));
});

test("ほかの人の画像を目印にしても、本人の画像だけを返す", async () => {
  const mine = createRows(5, ACCOUNT);
  const { readIds } = await create([...mine, ...createRows(30, OTHER)]);
  const ids = await readIds(`103.${newestFirst(createRows(30, OTHER))[0]}`);
  assert.ok(ids.length > 0);
  assert.ok(ids.every((id) => mine.some((row) => row.id === id)));
});

test("本人の範囲だけを索引の順に読み、並べ替えない", async () => {
  const { database, read } = await create(createRows(30, ACCOUNT));
  const plans: string[] = [];
  // 実行する SQL に EXPLAIN QUERY PLAN を付け、読み方だけを受け取る
  const connection: Database = {
    prepare: (sql) => database.prepare(`EXPLAIN QUERY PLAN ${sql}`),
    async batch(statements) {
      const [plan] = await database.batch(statements);
      plans.push(plan!.results.map((row) => row["detail"]).join("\n"));
      return [{ results: [] }];
    },
  };
  await read(undefined, connection);
  await read(`103.${toId("1")}`, connection);
  assert.deepEqual(plans, [
    "SEARCH images USING INDEX images_by_account (account_id=? AND published_at>?)",
    "SEARCH images USING INDEX images_by_account (account_id=? AND published_at>? AND (published_at,id)<(?,?))",
  ]);
});

test("行の ID か文言の名前が違えば、その画像の ID を入れて失敗を返す", async () => {
  for (const row of [{ id: "a" }, { id: toId("1"), phrase: "other" }]) {
    const { database } = await create([{ account: ACCOUNT, state: "published", publishedAt: 1, ...row }]);
    const listed = await list(database, ACCOUNT, Option$None());
    assert.deepEqual(listed, Result$Error(ListError$UnexpectedImage(row.id)));
  }
});
