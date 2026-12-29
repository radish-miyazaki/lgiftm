// アドレス欄の URL の読み方。アドレス欄と履歴は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { take_query } from "../../../build/dev/javascript/client/client/platform/location.mjs";

const ORIGIN = "https://screen.example";

// 画面を開いた後に、引数の値と、書き換えた後の URL を返す
function take(path: string) {
  const replaced: string[] = [];
  Object.assign(globalThis, {
    location: { href: ORIGIN + path },
    history: {
      replaceState(_state: null, _title: string, url: string | URL) {
        const next = new URL(url, ORIGIN + path);
        if (next.origin !== ORIGIN) throw new DOMException("ほかのホスト名", "SecurityError");
        replaced.push(next.href);
      },
    },
  });
  const values: unknown[] = [];
  const effect = Object(take_query("login", (value) => value));
  assert.deepEqual([...effect.synchronous], []);
  for (const run of effect.after_paint) {
    run({ dispatch: (value: unknown) => values.push(value), root: () => undefined });
  }
  return { values, replaced };
}

test("引数の値を画面を出した後に渡し、URL の引数を全部消す", () => {
  assert.deepEqual(take("/?login=cancelled&a=1"), { values: ["cancelled"], replaced: [`${ORIGIN}/`] });
  assert.deepEqual(take("/?a=1"), { values: [""], replaced: [`${ORIGIN}/`] });
  // 引数がなければ、履歴に触らない
  assert.deepEqual(take("/"), { values: [""], replaced: [] });
});

test("path が // で始まっても、同じホスト名のまま書き換える", () => {
  assert.deepEqual(take("//a/?login=failed"), { values: ["failed"], replaced: [`${ORIGIN}//a/`] });
});
