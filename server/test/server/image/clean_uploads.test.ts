// 検査前の画像の片付けを、置いた日時とキーを覚える偽の bucket で確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { Result$Error$0, Result$isOk, Result$Ok$0 } from "../../../build/dev/javascript/server/gleam.mjs";
import { clean_uploads } from "../../../build/dev/javascript/server/server/image/cleanup.mjs";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";
import { backend, migrate } from "../backend.ts";
import { createChecked } from "./checked.ts";

const NOW = 1_800_000_000;
const HOUR = 3600;
const OLD = (NOW - HOUR) * 1000;

const database = await backend.connect();
await migrate(database);

// files は、キーと、置いた日時（ミリ秒）。failing は、1 回目だけ失敗する操作
function create(files: Record<string, number>, failing?: "list" | "delete") {
  const objects = new Map(Object.entries(files));
  const calls: string[] = [];
  const unused = async () => assert.fail();
  const failOnce = (name: "list" | "delete") => {
    if (name !== failing) return;
    failing = undefined;
    throw new Error("失敗");
  };
  const bucket: Bucket = {
    async list({ prefix, limit }) {
      calls.push(`list ${prefix} ${limit}`);
      failOnce("list");
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
      return { objects: keys.slice(0, limit).map((key) => ({ key, uploaded: new Date(objects.get(key)!) })) };
    },
    async delete(keys) {
      calls.push("delete");
      failOnce("delete");
      for (const key of [keys].flat()) objects.delete(key);
    },
    get: unused,
    put: unused,
    head: unused,
  };
  return {
    calls,
    keys: () => [...objects.keys()],
    // 消した枚数か、失敗の理由
    async clean(now = NOW) {
      const result = await clean_uploads(bucket, await createChecked(database, now));
      return Result$isOk(result) ? Result$Ok$0(result) : Result$Error$0(result);
    },
  };
}

test("置いてから 1 時間たったものだけを、1 回の呼び出しで消す", async () => {
  const { clean, calls, keys } = create({
    "upload/a.gif": OLD,
    "upload/b.gif": OLD + 999,
    "upload/c.gif": OLD + 1000,
    "upload/d.gif": 0,
  });
  assert.equal(await clean(), 3);
  assert.deepEqual(keys(), ["upload/c.gif"]);
  assert.deepEqual(calls, ["list upload/ 100", "delete"]);
  assert.equal(await clean(NOW + 1), 1);
  assert.deepEqual(keys(), []);
});

test("消すものがなければ、消す処理を呼ばない", async () => {
  const { clean, calls } = create({ "upload/a.gif": OLD + 1000 });
  assert.equal(await clean(), 0);
  assert.deepEqual(calls, ["list upload/ 100"]);
});

test("公開用や停止用の bucket を渡しても、何も消さない", async () => {
  const files = { "i/a.gif": 0, "i/upload/b.gif": 0, "last-run.txt": 0 };
  const { clean, calls, keys } = create(files);
  assert.equal(await clean(), 0);
  assert.deepEqual(keys(), Object.keys(files));
  assert.deepEqual(calls, ["list upload/ 100"]);
});

test("1 回で調べきれない分は、次の回に片付ける", async () => {
  const names = Array.from({ length: 101 }, (_, index) => `upload/${String(index).padStart(3, "0")}.gif`);
  const { clean, keys } = create(Object.fromEntries(names.map((name) => [name, OLD])));
  assert.equal(await clean(), 100);
  assert.deepEqual(keys(), ["upload/100.gif"]);
  assert.equal(await clean(), 1);
});

test("探せないか、消せなければ、どちらかが分かる理由を返し、次の回に消す", async () => {
  const cases = [
    ["list", "検査前の画像を探せない: Error: 失敗"],
    ["delete", "古い検査前の画像を消せない: Error: 失敗"],
  ] as const;
  for (const [name, reason] of cases) {
    const { clean, keys } = create({ "upload/a.gif": 0 }, name);
    assert.equal(await clean(), reason);
    assert.deepEqual(keys(), ["upload/a.gif"]);
    assert.equal(await clean(), 1);
    assert.deepEqual(keys(), []);
  }
});
