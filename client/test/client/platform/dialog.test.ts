// dialog 要素の開け閉め。文書は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { close, open } from "../../../build/dev/javascript/client/client/platform/dialog.mjs";

class HTMLDialogElement {
  calls: string[] = [];
  showModal() {
    this.calls.push("showModal");
  }
  close() {
    this.calls.push("close");
  }
}

test("画面を出す前に、後ろを操作できない形で開き、閉じる", () => {
  const dialog = new HTMLDialogElement();
  Object.assign(globalThis, {
    HTMLDialogElement,
    document: { getElementById: (id: string) => (id === "a" ? dialog : null) },
  });
  const opening = Object(open("a"));
  assert.deepEqual([...opening.synchronous, ...opening.after_paint], []);
  for (const run of opening.before_paint) run({ dispatch: assert.fail, root: () => undefined });
  for (const run of Object(close("a")).synchronous) run({ dispatch: assert.fail });
  assert.deepEqual(dialog.calls, ["showModal", "close"]);
  for (const run of Object(close("none")).synchronous) run({ dispatch: assert.fail });
});
