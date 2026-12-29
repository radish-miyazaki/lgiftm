// 見える所まで動かす処理。文書は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { show } from "../../../build/dev/javascript/client/client/platform/scroll.mjs";

test("画面を替えた後に、見えていない分だけ動かす", () => {
  const shown: unknown[] = [];
  const element = { scrollIntoView: (options: ScrollIntoViewOptions) => shown.push(options) };
  Object.assign(globalThis, { document: { getElementById: (id: string) => (id === "a" ? element : null) } });
  for (const id of ["none", "a"]) {
    const effect = Object(show(id));
    assert.deepEqual([...effect.synchronous, ...effect.after_paint], []);
    for (const run of effect.before_paint) run({ dispatch: assert.fail, root: () => undefined });
  }
  assert.deepEqual(shown, [{ block: "nearest" }]);
});
