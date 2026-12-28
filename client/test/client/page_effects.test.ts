// 画面の操作から Web Worker への要求までをつないで動かす。Web Worker、時計、Canvas は偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Request, Response } from "../../build/dev/javascript/client/client/image_worker.ts";
import {
  app,
  Message$UserCancelledOpening,
  Message$UserClickedPlay,
  type Message$,
} from "../../build/dev/javascript/client/client/page.mjs";
import { max_file_bytes } from "../../build/dev/javascript/client/client/source.mjs";
import { Result$Ok$0 } from "../../build/dev/javascript/client/gleam.mjs";
import { dispatch, send, start_server_component } from "../../build/dev/javascript/lustre/lustre.mjs";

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
  // 頼まれているコマを返し、その番号を返す
  sendFrame() {
    const request = this.requests.at(-1);
    assert.ok(request?.kind === "frame");
    this.onmessage?.({ data: { kind: "frame", id: request.id, picture } });
    return request.index;
  }
}

const picture = { width: 1, height: 1, close() {} };
const workers: FakeWorker[] = [];
const listeners = new Map<string, (event: object) => void>();
let time = 0;
let timers: { at: number; callback: () => void }[] = [];
let drawn = 0;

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
    querySelector: () => ({ getContext: () => ({ drawImage: () => drawn++ }) }),
  },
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

async function start() {
  const runtime = Result$Ok$0(start_server_component(app(), undefined));
  assert.ok(runtime);
  await advance(0);
  return {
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
