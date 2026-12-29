// 削除の流れを、本物の SQL と、呼び出しを記録する偽の bucket で確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { type ImageId$, to_string } from "../../../build/dev/javascript/core/core/image_id.mjs";
import {
  type Result,
  Result$Error,
  Result$Error$0,
  Result$isOk,
  Result$Ok,
} from "../../../build/dev/javascript/server/gleam.mjs";
import {
  Buckets$Buckets,
  type DeleteError$,
  DeleteError$isNotErased,
  DeleteError$NotErased$reasons,
  delete$,
} from "../../../build/dev/javascript/server/server/image/delete.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import { backend, migrate } from "../backend.ts";

const NOW = 1_800_000_000;
const ACCOUNT = 7;
const OTHER = 8;
const ID = "abcdefghijklmnopqrstuvwxyz";
const NAMES = ["public", "stopped", "uploads"] as const;

type Name = (typeof NAMES)[number];
type Erase = (id: ImageId$) => Promise<Result<undefined, string>>;

const succeed: Erase = async () => Result$Ok(undefined);

function show(result: Result<undefined, DeleteError$>): string {
  if (Result$isOk(result)) return "Ok";
  const error = Result$Error$0(result)!;
  if (!DeleteError$isNotErased(error)) return error.constructor.name;
  return ["NotErased", ...DeleteError$NotErased$reasons(error)].join("、");
}

async function create() {
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results;
  await exec(`INSERT INTO accounts (id, is_allowed) VALUES (${ACCOUNT}, 0), (${OTHER}, 1)`);
  await exec(
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
     VALUES ('${ID}', ${ACCOUNT}, 'k', 'lgtm', 10, 'published', 0, 0)`,
  );
  const image = async () => {
    const [row] = await exec("SELECT state, state_changed_at FROM images");
    return [row?.["state"], row?.["state_changed_at"]];
  };
  // 画像を消した bucket と、そのときの行の状態
  const erased: string[] = [];
  const record =
    (name: Name, erase: Erase): Erase =>
    async (id) => {
      erased.push(`${name} ${to_string(id)} ${(await image())[0]}`);
      return erase(id);
    };
  return {
    database,
    image,
    erased,
    async remove({
      id = ID,
      account = ACCOUNT,
      now = NOW,
      connection = database,
      ...erases
    }: Partial<Record<Name, Erase>> & { id?: string; account?: number; now?: number; connection?: Database } = {}) {
      const [open, stopped, uploads] = NAMES.map((name) => record(name, erases[name] ?? succeed));
      return show(await delete$(connection, account, id, Buckets$Buckets(open!, stopped!, uploads!), now));
    },
  };
}

test("発行を許されていなくても、本人の画像を削除中にしてから、3 つの bucket から消せる", async () => {
  const { remove, image, erased } = await create();
  assert.equal(await remove(), "Ok");
  assert.deepEqual(
    erased,
    NAMES.map((name) => `${name} ${ID} deleting`),
  );
  assert.deepEqual(await image(), ["deleting", NOW]);
});

test("ほかの人の画像、ない画像、形の違う ID は、同じ結果で断り、何も変えない", async () => {
  const { remove, image, erased } = await create();
  for (const changes of [
    { account: OTHER },
    { id: "abcdefghijklmnopqrstuvwxy0" },
    { id: "" },
    { id: `${ID}.gif` },
    { id: ID.toUpperCase() },
    { id: "../abcdefghijklmnopqrstuvw" },
  ]) {
    assert.equal(await remove(changes), "NotFound", JSON.stringify(changes));
  }
  assert.deepEqual(erased, []);
  assert.deepEqual(await image(), ["published", 0]);
});

test("消せない bucket があっても、残りから消し、理由を返す。もう一度削除すると、全部から消し直す", async () => {
  const failures: [string, Erase][] = [
    ["失敗", async () => Result$Error("失敗")],
    ["TypeError: 途中の例外", async () => Promise.reject(new TypeError("途中の例外"))],
    [
      "TypeError: すぐの例外",
      () => {
        throw new TypeError("すぐの例外");
      },
    ],
  ];
  const labels = { public: "公開用", stopped: "停止用", uploads: "検査前" };
  for (const name of NAMES) {
    for (const [reason, erase] of failures) {
      const { remove, image, erased } = await create();
      assert.equal(await remove({ [name]: erase }), `NotErased、${labels[name]}: ${reason}`);
      assert.equal(erased.length, 3);
      assert.equal(await remove({ now: NOW + 10 }), "Ok");
      assert.equal(erased.length, 6);
      assert.deepEqual(await image(), ["deleting", NOW]);
    }
  }
});

test("全部の bucket で失敗したら、理由を全部返す", async () => {
  const { remove } = await create();
  const fail: Erase = async () => Result$Error("失敗");
  assert.equal(
    await remove({ public: fail, stopped: fail, uploads: fail }),
    "NotErased、公開用: 失敗、停止用: 失敗、検査前: 失敗",
  );
});

test("D1 が失敗したら、画像を消さない", async () => {
  const { remove, image, erased } = await create();
  const connection: Database = {
    prepare: () => ({ bind: () => connection.prepare("") }),
    batch: async () => Promise.reject(new Error("失敗")),
  };
  assert.equal(await remove({ connection }), "NotConfirmed");
  assert.deepEqual(erased, []);
  assert.deepEqual(await image(), ["published", 0]);
});

test("D1 で確定した後に応答だけが失敗しても、もう一度削除すると、全部から消す", async () => {
  const { remove, image, erased, database } = await create();
  const connection: Database = {
    prepare: (sql) => database.prepare(sql),
    batch: async (statements) => {
      await database.batch(statements);
      throw new Error("応答がない");
    },
  };
  assert.equal(await remove({ connection }), "NotConfirmed");
  assert.deepEqual(erased, []);
  assert.equal(await remove({ now: NOW + 10 }), "Ok");
  assert.equal(erased.length, 3);
  assert.deepEqual(await image(), ["deleting", NOW]);
});
