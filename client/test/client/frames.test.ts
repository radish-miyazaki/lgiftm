import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrames } from "../../src/client/gif/frames.ts";

function create(capacity: number, count = 5) {
  const log: string[] = [];
  const get = createFrames<{ index: number }, number>({
    *decode() {
      log.push("最初から");
      // 本物と同じように、1 つの画面を書き換えて返す
      const screen = { index: 0 };
      for (; screen.index < count; screen.index++) yield screen;
    },
    copy({ index }) {
      log.push(`写す ${index}`);
      return index;
    },
    discard: (index) => log.push(`捨てる ${index}`),
    capacity,
  });
  return { get, take: () => log.splice(0) };
}

test("頼まれたコマまで進め、頼まれたコマだけを写す", () => {
  const { get, take } = create(5);
  assert.equal(get(0), 0);
  assert.equal(get(3), 3);
  assert.deepEqual(take(), ["最初から", "写す 0", "写す 3"]);
});

test("残してあるコマは、展開し直さない", () => {
  const { get, take } = create(5);
  for (const index of [0, 1, 2, 3, 4]) get(index);
  take();
  for (const index of [0, 1, 2, 3, 4, 0]) assert.equal(get(index), index);
  assert.deepEqual(take(), []);
});

test("古いコマから捨て、戻るときは最初からやり直す", () => {
  const { get, take } = create(2);
  for (const index of [0, 1, 2]) get(index);
  assert.deepEqual(take(), ["最初から", "写す 0", "写す 1", "写す 2", "捨てる 0"]);
  assert.equal(get(1), 1);
  assert.equal(get(0), 0);
  assert.equal(get(3), 3);
  assert.deepEqual(take(), ["最初から", "写す 0", "捨てる 1", "写す 3", "捨てる 2"]);
});

test("ないコマを頼むと、例外を投げる", () => {
  assert.throws(() => create(2).get(5), RangeError);
});
