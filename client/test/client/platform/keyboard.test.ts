// Enter の押し続けを止める処理。文書は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { ignore_repeated_enter } from "../../../build/dev/javascript/client/client/platform/keyboard.mjs";

test("Enter の、キーの自動の繰り返しだけを止める", () => {
  const listeners: [string, (event: object) => void][] = [];
  Object.assign(globalThis, {
    document: { addEventListener: (...listener: (typeof listeners)[number]) => listeners.push(listener) },
  });
  for (const run of Object(ignore_repeated_enter()).synchronous) run({ dispatch: assert.fail });
  assert.deepEqual(
    listeners.map(([name]) => name),
    ["keydown"],
  );
  for (const [key, repeat, expected] of [
    ["Enter", false, 0],
    ["Enter", true, 1],
    [" ", true, 0],
    ["Tab", true, 0],
    ["ArrowDown", true, 0],
  ] as const) {
    let prevented = 0;
    listeners[0]![1]({ key, repeat, preventDefault: () => prevented++ });
    assert.equal(prevented, expected, `${key} ${repeat}`);
  }
});
