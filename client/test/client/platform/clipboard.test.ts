// クリップボードに書く処理。ブラウザの機能は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { copy } from "../../../build/dev/javascript/client/client/platform/clipboard.mjs";

// 次に描くときまで待つ
const frames: (() => void)[] = [];
Object.assign(globalThis, { requestAnimationFrame: (callback: () => void) => frames.push(callback) });
const draw = () => {
  for (const frame of frames.splice(0)) frame();
};

const replaceClipboard = (clipboard: object | undefined) =>
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard } });

test("押した処理の中で書き、書けたか、書けなかったかを 1 回だけ知らせる", async () => {
  const written: string[] = [];
  for (const [clipboard, expected] of [
    [{ writeText: async (text: string) => void written.push(text) }, "copied"],
    [{ writeText: () => Promise.reject(new Error("許可がない")) }, "failed"],
    // 古いブラウザ
    [undefined, "failed"],
  ] as const) {
    replaceClipboard(clipboard);
    const messages: string[] = [];
    const effect = Object(copy("![LGTM](a)", "copied", "failed"));
    assert.deepEqual([...effect.before_paint, ...effect.after_paint], []);
    for (const run of effect.synchronous) run({ dispatch: (message: string) => messages.push(message) });
    if (expected === "copied") assert.deepEqual(written, ["![LGTM](a)"]);
    await setImmediate();
    // 前の結果を消した画面を描く前に、同じ文に戻さない
    assert.deepEqual(messages, []);
    draw();
    assert.deepEqual(messages, [expected]);
  }
});

test("前に押した分の結果が遅れて届いても、最後に押した分の結果だけを知らせる", async () => {
  for (const isFirstLate of [true, false]) {
    const writes: PromiseWithResolvers<void>[] = [];
    replaceClipboard({
      writeText() {
        const write = Promise.withResolvers<void>();
        writes.push(write);
        return write.promise;
      },
    });
    const messages: string[] = [];
    for (const name of ["1", "2"]) {
      const effect = Object(copy(name, `copied ${name}`, `failed ${name}`));
      for (const run of effect.synchronous) run({ dispatch: (message: string) => messages.push(message) });
    }
    const answers = [() => writes[0]!.reject(new Error("許可がない")), () => writes[1]!.resolve()];
    for (const answer of isFirstLate ? answers.toReversed() : answers) {
      answer();
      await setImmediate();
      draw();
    }
    assert.deepEqual(messages, ["copied 2"]);
  }
});
