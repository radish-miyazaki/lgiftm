// 画面の操作から Web Worker への要求までをつないで動かす。Web Worker、時計、Canvas は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Request, Response } from "../../build/dev/javascript/client/client/platform/player.ts";
import { Account$Checking } from "../../build/dev/javascript/client/client/account.mjs";
import {
  closed,
  Message$BrowserClosedDialog,
  Message$UserClickedOpen,
} from "../../build/dev/javascript/client/client/gallery.mjs";
import {
  app,
  Message$ApiCheckedAccount,
  Message$ApiEndedSession,
  Message$ApiPublishedGif,
  Message$GallerySentMessage,
  Message$UserCancelledExporting,
  Message$UserCancelledOpening,
  Message$UserClickedCopy,
  Message$UserClickedExport,
  Message$UserClickedLogout,
  Message$UserClickedPlay,
  type Message$,
  Model$Model,
  update,
} from "../../build/dev/javascript/client/client/page.mjs";
import { ExportedGif$ExportedGif } from "../../build/dev/javascript/client/client/publish.mjs";
import { max_file_bytes } from "../../build/dev/javascript/client/client/source.mjs";
import { Result$Ok, Result$Ok$0 } from "../../build/dev/javascript/client/gleam.mjs";
import { Option$None } from "../../build/dev/javascript/gleam_stdlib/gleam/option.mjs";
import { dispatch, send, start_server_component } from "../../build/dev/javascript/lustre/lustre.mjs";
import { register_callback } from "../../build/dev/javascript/lustre/lustre/server_component.mjs";

class FakeWorker {
  onmessage?: (event: { data: Response }) => void;
  isTerminated = false;
  readonly requests: Request[] = [];
  constructor() {
    workers.push(this);
  }
  postMessage(request: Request) {
    this.requests.push(request);
  }
  terminate() {
    this.isTerminated = true;
  }
  open(delays: number[]) {
    this.onmessage?.({ data: { kind: "opened", delays, picture } });
  }
  export(...sizes: number[]) {
    this.onmessage?.({ data: { kind: "exported", parts: sizes.map((size) => new Uint8Array(size)) } });
  }
  // 頼まれているコマを返し、その番号を返す
  sendFrame() {
    const request = this.requests.at(-1);
    assert.ok(request?.kind === "frame");
    this.onmessage?.({ data: { kind: "frame", id: request.id, picture } });
    return request.index;
  }
}

const picture = { width: 480, height: 240, close() {} };
const workers: FakeWorker[] = [];
const listeners = new Map<string, (event: object) => void>();
let time = 0;
let timers: { at: number; callback: () => void }[] = [];
let drawn = 0;
let captions = 0;
const fonts = new Set<string>();
const context = {
  font: "",
  drawImage: () => drawn++,
  measureText: () => ({
    actualBoundingBoxLeft: 0,
    actualBoundingBoxRight: 100,
    actualBoundingBoxAscent: 84,
    actualBoundingBoxDescent: 0,
  }),
  strokeText() {},
  fillText() {
    captions++;
    fonts.add(context.font);
  },
};
const urls: string[] = [];
const body = {};
// フォーカスのある要素。要素が消えると、ブラウザは body に移す
let activeElement: object = body;

async function advance(milliseconds: number) {
  time += milliseconds;
  const due = timers.filter(({ at }) => at <= time);
  timers = timers.filter(({ at }) => at > time);
  for (const { callback } of due) callback();
  // Lustre が、画面を更新してから effect を動かす
  await setImmediate();
}

Object.assign(globalThis, {
  Worker: FakeWorker,
  document: {
    addEventListener: (name: string, listener: (event: object) => void) => listeners.set(name, listener),
    querySelector: () => ({ getContext: () => context }),
    body,
    get activeElement() {
      return activeElement;
    },
    getElementById: (id: string) => ({
      focus() {
        activeElement = { id };
      },
    }),
  },
  // 「戻る」で戻ったときの動きは、account.test.ts で確かめる
  addEventListener() {},
  // API の応答は、account.test.ts と publish.test.ts で確かめる
  fetch: () => new Promise(() => {}),
  matchMedia: () => ({ matches: false }),
  setTimeout(callback: () => void, milliseconds: number) {
    const timer = { at: time + milliseconds, callback };
    timers.push(timer);
    return timer;
  },
  clearTimeout(timer: object) {
    timers = timers.filter((other) => other !== timer);
  },
});
performance.now = () => time;
URL.createObjectURL = (gif) => {
  assert.ok(gif instanceof Blob);
  return `blob:${urls.push(`${gif.type} ${gif.size}`)}`;
};
URL.revokeObjectURL = (url) => void urls.push(`revoke ${url}`);

async function start() {
  const runtime = Result$Ok$0(start_server_component(app(), undefined));
  assert.ok(runtime);
  const updates: string[] = [];
  send(
    runtime,
    register_callback((update) => void updates.push(JSON.stringify(update))),
  );
  await advance(0);
  return {
    // 最後の更新で変わった画面の一部
    lastUpdate: () => updates.at(-1) ?? "",
    async act(message: Message$) {
      send(runtime, dispatch(message));
      await advance(0);
    },
    async drop(size = 1) {
      listeners.get("drop")!({ preventDefault() {}, dataTransfer: { files: [{ name: "a.gif", size }] } });
      await advance(0);
      return workers.at(-1)!;
    },
  };
}

test("ドロップした GIF を、コマごとの時間で再生し、止める", async () => {
  const { act, drop } = await start();
  const worker = await drop();
  worker.open([5, 20]);
  await advance(0);
  const before = drawn;
  const next = async (wait: number) => {
    const index = worker.sendFrame();
    await advance(wait - 1);
    const early = drawn;
    await advance(1);
    return [index, early - before, drawn - before];
  };
  assert.deepEqual(await next(50), [1, 0, 1]);
  assert.deepEqual(await next(200), [0, 1, 2]);

  assert.equal(worker.sendFrame(), 1);
  await act(Message$UserClickedPlay());
  await advance(1_000);
  assert.equal(drawn - before, 2);
  // 止めたコマの次から続ける
  await act(Message$UserClickedPlay());
  assert.equal(worker.sendFrame(), 1);
  await advance(0);
  assert.equal(drawn - before, 3);
  assert.equal(captions, drawn);
  // 高さ 240 の画像に合わせた大きさで描く
  assert.match([...fonts].join(), /^900 96(\.\d+)?px [^0-9]+$/);
});

test("中止するか、大きすぎるファイルを選ぶと、開いている途中の画像をやめる", async () => {
  const { act, drop } = await start();
  const first = await drop();
  await act(Message$UserCancelledOpening());
  assert.equal(first.isTerminated, true);

  const second = await drop();
  assert.equal(second.isTerminated, false);
  assert.equal(await drop(max_file_bytes + 1), second);
  assert.equal(second.isTerminated, true);
});

test("Web Worker が画像を断ると、その理由を出す", async () => {
  const { drop, lastUpdate } = await start();
  for (const [reason, expected] of [
    ["too-narrow", /長い辺/],
    ["unsupported", /対応していない/],
    ["知らない名前", /再読み込み/],
  ] as const) {
    const worker = await drop();
    worker.onmessage?.({ data: { kind: "failed", reason } });
    await advance(0);
    assert.match(lastUpdate(), expected);
    assert.equal(worker.isTerminated, true);
  }
});

test("中止のボタンが消えたら、始めるときに押したものへフォーカスを移し、ほかの所にあれば動かさない", () => {
  const model = Model$Model(Option$None(), Option$None(), Account$Checking(), closed);
  const cancel = (message: Message$, focused: object) => {
    activeElement = focused;
    const { before_paint } = Object(update(model, message)[1]);
    for (const run of before_paint) run({ dispatch: assert.fail, root: () => undefined });
    return activeElement;
  };
  const other = { id: "other" };
  for (const [message, id] of [
    [Message$UserCancelledOpening(), "picker"],
    [Message$UserCancelledExporting(), "export"],
  ] as const) {
    assert.deepEqual(cancel(message, body), { id });
    assert.equal(cancel(message, other), other);
  }
});

test("Enter を押し続けたときの、キーの自動の繰り返しを止める", async () => {
  await start();
  let prevented = 0;
  for (const repeat of [false, true]) {
    listeners.get("keydown")!({ key: "Enter", repeat, preventDefault: () => prevented++ });
  }
  assert.equal(prevented, 1);
});

test("ログアウトの答えを待つ間にドロップした画像は、開かない", async () => {
  const { act, drop } = await start();
  await act(Message$ApiCheckedAccount(Result$Ok(true)));
  await act(Message$UserClickedLogout());
  const count = workers.length;
  await drop();
  assert.equal(workers.length, count);
  await act(Message$ApiEndedSession(Result$Ok(undefined)));
  await drop();
  assert.equal(workers.length, count + 1);
});

test("公開した画像の一覧の上にドロップした画像は、閉じるまで開かない", async () => {
  const { act, drop } = await start();
  await act(Message$GallerySentMessage(Message$UserClickedOpen()));
  const count = workers.length;
  await drop();
  assert.equal(workers.length, count);
  await act(Message$GallerySentMessage(Message$BrowserClosedDialog()));
  await drop();
  assert.equal(workers.length, count + 1);
});

test("プレビューと同じ時間で書き出し、ダウンロードの URL を作る", async () => {
  const { act, drop } = await start();
  (await drop()).open([0, 5]);
  await advance(0);
  await act(Message$UserClickedExport());
  const moving = workers.at(-1)!;
  assert.deepEqual(
    moving.requests.map((request) => request.kind === "export" && [...request.delays]),
    [[10, 5]],
  );
  moving.export(2, 3);
  await advance(0);

  (await drop()).open([]);
  await advance(0);
  await act(Message$UserClickedExport());
  const still = workers.at(-1)!;
  assert.deepEqual(
    still.requests.map((request) => request.kind === "export" && [...request.delays]),
    [[240]],
  );
  still.export(4);
  assert.deepEqual(urls, ["revoke ", "image/gif 5", "revoke blob:2", "image/gif 4"]);
});

test("中止するか、別の画像を選ぶと、書き出しをやめる", async () => {
  const { act, drop, lastUpdate } = await start();
  (await drop()).open([]);
  await advance(0);
  await act(Message$UserClickedExport());
  assert.match(lastUpdate(), /作成しています/);
  workers.at(-1)!.onmessage!({ data: { kind: "export-failed" } });
  await advance(0);
  assert.match(lastUpdate(), /作成できませんでした/);

  await act(Message$UserClickedExport());
  const first = workers.at(-1)!;
  await act(Message$UserCancelledExporting());
  assert.equal(first.isTerminated, true);

  await act(Message$UserClickedExport());
  const second = workers.at(-1)!;
  assert.equal(second.isTerminated, false);
  const opening = await drop();
  assert.deepEqual([second.isTerminated, opening.isTerminated], [true, false]);
  // 開いている途中で書き出すと、開くほうをやめる
  await act(Message$UserClickedExport());
  assert.deepEqual([opening.isTerminated, workers.at(-1)!.isTerminated], [true, false]);

  // 大きすぎるファイルを選んでも、書き出しをやめる
  await drop(max_file_bytes + 1);
  assert.equal(workers.at(-1)!.isTerminated, true);
});

test("公開した画像の Markdown をコピーし、できたかを知らせる", async () => {
  const { act, lastUpdate } = await start();
  const written: string[] = [];
  const clipboard = { writeText: async (text: string) => void written.push(text) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard } });
  await act(Message$ApiPublishedGif(ExportedGif$ExportedGif(new Blob(), "blob:a", 1, 1, "a"), "https://img.example/a"));
  Object.assign(globalThis, { requestAnimationFrame: queueMicrotask });
  await act(Message$UserClickedCopy("![LGTM](a)"));
  await advance(0);
  assert.deepEqual(written, ["![LGTM](a)"]);
  assert.match(lastUpdate(), /コピーしました/);
});
