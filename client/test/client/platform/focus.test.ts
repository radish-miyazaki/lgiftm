// フォーカスを移す処理。文書は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { move, restore } from "../../../build/dev/javascript/client/client/platform/focus.mjs";

test("画面を替えた後に、ほかの要素にフォーカスがあっても移す", () => {
  const focused: string[] = [];
  Object.assign(globalThis, {
    document: {
      activeElement: {},
      getElementById: (id: string) => (id === "a" ? { focus: () => focused.push(id) } : null),
    },
  });
  for (const id of ["none", "a"]) {
    const effect = Object(move(id));
    assert.deepEqual([...effect.synchronous, ...effect.after_paint], []);
    for (const run of effect.before_paint) run({ dispatch: assert.fail, root: () => undefined });
  }
  assert.deepEqual(focused, ["a"]);
});

test("画面を替えた後に、フォーカスのあった要素が消えていたときだけ移す", () => {
  const focused: string[] = [];
  const body = {};
  const run = (id: string, activeElement: object) => {
    const element = { focus: (options: FocusOptions) => focused.push(`${id} ${JSON.stringify(options)}`) };
    Object.assign(globalThis, {
      document: { body, activeElement, getElementById: (found: string) => (found === "a" ? element : null) },
    });
    const effect = Object(restore(id));
    assert.deepEqual([...effect.synchronous, ...effect.after_paint], []);
    for (const move of effect.before_paint) move({ dispatch: assert.fail, root: () => undefined });
  };
  run("a", {});
  assert.deepEqual(focused, []);
  run("none", body);
  assert.deepEqual(focused, []);
  run("a", body);
  assert.deepEqual(focused, ['a {"preventScroll":true}']);
});
