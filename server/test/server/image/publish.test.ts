// 発行の流れを、本物の SQL と、呼ばれるたびに決めた結果を返す store で確かめる。
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type ImageId$, to_string } from "../../../build/dev/javascript/core/core/image_id.mjs";
import {
  BitArray$BitArray,
  type Result,
  Result$Error,
  Result$Error$0,
  Result$isOk,
  Result$Ok$0,
} from "../../../build/dev/javascript/server/gleam.mjs";
import { check, type Gif$, type GifError$ } from "../../../build/dev/javascript/server/server/image/gif.mjs";
import {
  draft,
  publish,
  type StoreError$,
  StoreError$ImageExists,
  StoreError$Interrupted,
  StoreError$InvalidGif,
  StoreError$SizeMismatch,
  StoreError$StoreFailed,
} from "../../../build/dev/javascript/server/server/image/publish.mjs";
import type { CompletionError$ } from "../../../build/dev/javascript/server/server/image/publication.mjs";
import type { Request$ } from "../../../build/dev/javascript/server/server/image/record.mjs";
import type { Database } from "../../../build/dev/javascript/server/server/platform/d1.ts";
import { backend, migrate } from "../backend.ts";

const NOW = 1_800_000_000;
const REQUEST_KEY = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const BYTES = 100;

type Stored = Result<Gif$, StoreError$>;
type CheckRun = () => Promise<Result<undefined, CompletionError$>>;
type Store = (id: ImageId$, request: Request$, checkRun: CheckRun) => Promise<Stored>;

// 16×17 で 2 コマの GIF
const FRAME = [...[0x21, 0xf9, 4, 4, 5, 0, 0, 0], ...[0x2c, 0, 0, 0, 0, 16, 0, 16, 0, 0, 2, 2, 0x4c, 1, 0]];
const GIF_BYTES = Uint8Array.of(
  ...new TextEncoder().encode("GIF89a"),
  ...[16, 0, 17, 0, 0, 0, 0],
  ...[0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0],
  ...FRAME,
  ...FRAME,
  0x3b,
);
const checked: Result<Gif$, GifError$> = check(BitArray$BitArray(GIF_BYTES));

const succeed: Store = async () => {
  assert.ok(Result$isOk(checked));
  return checked;
};
const failWith =
  (error: StoreError$): Store =>
  async () =>
    Result$Error(error);
// 続けてよいかを確かめ、断られたら、画像を置かずに終える
const checkAndSucceed: Store = async (id, request, checkRun) => {
  const result = await checkRun();
  return Result$isOk(result)
    ? succeed(id, request, checkRun)
    : Result$Error(StoreError$Interrupted(Result$Error$0(result)!));
};
const unused: Store = async () => assert.fail("画像を置いた");

// 型の名前と中身を、内側まで並べる
function show(value: unknown): string {
  if (typeof value !== "object" || value === null) return String(value);
  return [value.constructor.name, ...Object.values(value).map(show)].join(" ");
}

async function create(context: TestContext) {
  const database = await backend.connect();
  await migrate(database);
  const exec = async (sql: string) => (await database.batch([database.prepare(sql)]))[0]!.results;
  // 5 と 9 は、ほかの人。発行した画像がある
  await exec("INSERT INTO accounts (id, is_allowed) VALUES (5, 0), (7, 1), (9, 1)");
  await exec(
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at, published_at)
     VALUES ('${"0".repeat(26)}', 5, 'a', 'lgtm', 1, 'published', 0, 0),
            ('${"z".repeat(26)}', 9, 'b', 'lgtm', 1, 'published', 0, 0)`,
  );
  await exec("INSERT INTO settings (id, daily_image_limit, total_bytes_limit) VALUES (1, 2, 1000)");
  const { mock: log } = context.mock.method(console, "error", () => {});
  return {
    database,
    exec,
    log,
    // 成功なら ID、失敗なら理由
    async send(store: Store, { now = (): number => NOW, connection = database, bytes = BYTES } = {}): Promise<string> {
      const input = draft(7, REQUEST_KEY, "ship-it", bytes);
      assert.ok(Result$isOk(input));
      const result = await publish(connection, Result$Ok$0(input)!, store, now);
      return Result$isOk(result) ? to_string(Result$Ok$0(result)!) : show(Result$Error$0(result));
    },
    image: async () => ({ ...(await exec("SELECT * FROM images WHERE account_id = 7"))[0] }),
  };
}

test("発行すると、置いた画像と同じ ID を返し、もう一度送っても置かずに同じ ID を返す", async (t) => {
  const { send, image, exec } = await create(t);
  const ids: string[] = [];
  let time = NOW;
  const id = await send(
    async (imageId, request, checkRun) => {
      ids.push(to_string(imageId));
      assert.deepEqual({ ...request }, { account_id: 7, request_key: REQUEST_KEY, phrase: "ship-it", bytes: BYTES });
      const row = await image();
      assert.deepEqual([row["state"], row["state_changed_at"], row["run_started_at"]], ["preparing", NOW, NOW + 1]);
      return succeed(imageId, request, checkRun);
    },
    { now: () => time++ },
  );
  assert.match(id, /^[a-z0-9]{26}$/);
  assert.deepEqual(ids, [id]);
  const row = await image();
  assert.deepEqual(
    [row["id"], row["request_key"], row["phrase"], row["bytes"], row["state"], row["published_at"]],
    [id, REQUEST_KEY, "ship-it", BYTES, "published", NOW + 2],
  );
  assert.deepEqual([row["width"], row["height"], row["frame_count"]], [16, 17, 2]);
  assert.equal(await send(unused), id);
  assert.deepEqual((await exec("SELECT image_count FROM usage_daily")).map(Object.values), [[1]]);
});

test("枠を取れないか、同じ番号の実行が動いていれば、画像を置かない", async (t) => {
  const { send, exec } = await create(t);
  await exec("UPDATE accounts SET is_allowed = 0");
  assert.equal(await send(unused), "NotReserved NotAllowed");
  await exec("UPDATE accounts SET is_allowed = 1");
  await send(async (...values) => {
    assert.equal(await send(unused), "NotStarted Running");
    assert.equal(await send(unused, { bytes: BYTES + 1 }), "NotReserved KeyUsed");
    return succeed(...values);
  });
});

test("GIF の形が違えば、画像を片付ける状態にし、同じ番号を断る", async (t) => {
  const { send, image, log } = await create(t);
  let time = NOW;
  assert.equal(await send(failWith(StoreError$InvalidGif()), { now: () => time++ }), "NotStored InvalidGif");
  const row = await image();
  assert.deepEqual([row["state"], row["state_changed_at"]], ["deleting", NOW + 2]);
  assert.equal(await send(unused), "NotReserved KeyUsed");
  assert.equal(log.callCount(), 0);
});

test("ほかの理由で置けなければ、同じ番号ですぐに送り直せる", async (t) => {
  const cases: [Store, string][] = [
    [failWith(StoreError$SizeMismatch()), "NotStored SizeMismatch"],
    [failWith(StoreError$ImageExists()), "NotStored ImageExists"],
    [failWith(StoreError$StoreFailed("R2 の失敗")), "NotStored StoreFailed R2 の失敗"],
    [async () => Promise.reject(new TypeError("途中の例外")), "NotStored StoreFailed TypeError: 途中の例外"],
    [
      () => {
        throw new TypeError("すぐの例外");
      },
      "NotStored StoreFailed TypeError: すぐの例外",
    ],
  ];
  for (const [store, expected] of cases) {
    const { send, image, log } = await create(t);
    assert.equal(await send(store), expected);
    const { id, state, run } = await image();
    assert.deepEqual([state, run], ["preparing", null], expected);
    assert.equal(await send(succeed), id, expected);
    assert.equal(log.callCount(), 0, expected);
  }
});

test("画像を置いている間に許可が外れるか、発行が止まったら、理由を返して公開にしない", async (t) => {
  for (const [stop, restart, expected] of [
    ["UPDATE accounts SET is_allowed = 0", "UPDATE accounts SET is_allowed = 1", "PermissionLost"],
    ["UPDATE settings SET is_stopped = 1", "UPDATE settings SET is_stopped = 0", "PublishingStopped"],
    [`UPDATE settings SET stopped_until = ${NOW + 1}`, "UPDATE settings SET stopped_until = 0", "PublishingStopped"],
  ] as const) {
    const { send, exec, image } = await create(t);
    const result = await send(async (...values) => {
      await exec(stop);
      return succeed(...values);
    });
    assert.equal(result, `NotCompleted ${expected}`);
    assert.equal((await image())["state"], "preparing", stop);
    await exec(restart);
    assert.equal(await send(succeed), (await image())["id"], stop);
  }
});

test("画像を置いている間に削除が始まったら、公開にしない", async (t) => {
  for (const change of [
    "UPDATE images SET state = 'deleting' WHERE account_id = 7",
    "DELETE FROM images WHERE account_id = 7",
  ]) {
    for (const store of [succeed, checkAndSucceed]) {
      const { send, exec, image } = await create(t);
      const result = await send(async (id, request, checkRun) => {
        await exec(change);
        const check = await checkRun();
        assert.equal(show(Result$isOk(check) || Result$Error$0(check)), "Deleted", change);
        return store(id, request, checkRun);
      });
      assert.equal(result, "NotCompleted Deleted", change);
      assert.notEqual((await image())["state"], "published", change);
    }
  }
});

test("別の実行に引き継がれたら、公開にせず、引き継いだ実行も終えない", async (t) => {
  for (const store of [succeed, checkAndSucceed]) {
    const { send, image } = await create(t);
    const finished = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let late: Promise<string> | undefined;
    const result = await send(async (...values) => {
      late = send(
        async (...lateValues) => {
          started.resolve();
          await finished.promise;
          return checkAndSucceed(...lateValues);
        },
        { now: () => NOW + 300 },
      );
      await started.promise;
      return store(...values);
    });
    assert.equal(result, "NotCompleted TakenOver");
    finished.resolve();
    assert.equal(await late, (await image())["id"]);
  }
});

test("引き継いだ実行が先に終わったら、同じ ID を返す。確かめてから続ける側は、途中でやめる", async (t) => {
  for (const store of [succeed, checkAndSucceed]) {
    const { send, image } = await create(t);
    let first: string | undefined;
    const result = await send(async (...values) => {
      first = await send(succeed, { now: () => NOW + 300 });
      return store(...values);
    });
    assert.equal(first, (await image())["id"]);
    assert.equal((await image())["state"], "published");
    assert.equal(result, store === succeed ? first : "NotCompleted TakenOver");
  }
});

test("D1 が失敗したら、どこで失敗したかを返す", async (t) => {
  // batch の呼び出しのうち、failing 番目だけを失敗させる
  const cases: [failing: number[], store: Store, expected: string, logs: number][] = [
    [[1], unused, "NotReserved ReservationFailed BatchFailed Error: 失敗", 0],
    [[2], unused, "NotStarted RunFailed BatchFailed Error: 失敗", 0],
    [[2, 3], unused, "NotStarted RunFailed BatchFailed Error: 失敗", 1],
    [[3], succeed, "NotCompleted CompletionFailed BatchFailed Error: 失敗", 0],
    [[3, 4], succeed, "NotCompleted CompletionFailed BatchFailed Error: 失敗", 1],
    [[3], checkAndSucceed, "NotCompleted CompletionFailed BatchFailed Error: 失敗", 0],
    [[3], failWith(StoreError$InvalidGif()), "NotStored InvalidGif", 1],
    [[3], failWith(StoreError$SizeMismatch()), "NotStored SizeMismatch", 1],
  ];
  for (const [failing, store, expected, logs] of cases) {
    const { database, send, log, image } = await create(t);
    let calls = 0;
    const connection: Database = {
      prepare: (sql) => database.prepare(sql),
      batch: async (statements) => {
        if (failing.includes(++calls)) throw new Error("失敗");
        return database.batch(statements);
      },
    };
    const label = `${expected} ${failing}`;
    assert.equal(await send(store, { connection }), expected, label);
    assert.deepEqual(
      log.calls.map((call) => call.arguments),
      Array.from({ length: logs }, () => ["発行の実行を終えられない", "Error: 失敗"]),
      label,
    );
    if (logs === 0) assert.equal((await image())["run"] ?? null, null, label);
  }
});

test("D1 で確定した後に応答だけが失敗しても、同じ番号ですぐに送り直せる", async (t) => {
  for (const [lost, store, expected] of [
    [1, unused, "NotReserved ReservationFailed BatchFailed Error: 応答がない"],
    [2, unused, "NotStarted RunFailed BatchFailed Error: 応答がない"],
    [3, succeed, "NotCompleted CompletionFailed BatchFailed Error: 応答がない"],
  ] as const) {
    const { database, send, image, exec } = await create(t);
    let calls = 0;
    const connection: Database = {
      prepare: (sql) => database.prepare(sql),
      batch: async (statements) => {
        const results = await database.batch(statements);
        if (++calls === lost) throw new Error("応答がない");
        return results;
      },
    };
    assert.equal(await send(store, { connection }), expected);
    assert.equal((await image())["state"], lost === 3 ? "published" : "preparing");
    assert.equal(await send(lost === 3 ? unused : succeed), (await image())["id"]);
    assert.deepEqual((await exec("SELECT image_count FROM usage_daily")).map(Object.values), [[1]]);
  }
});

test("行の ID の形が違えば、画像を置かない", async (t) => {
  const { send, exec } = await create(t);
  await exec(
    `INSERT INTO images (id, account_id, request_key, phrase, bytes, state, state_changed_at)
     VALUES ('../a', 7, '${REQUEST_KEY}', 'lgtm', ${BYTES}, 'preparing', 0)`,
  );
  assert.equal(await send(unused), "NotReserved ReservationFailed UnexpectedRows");
});
