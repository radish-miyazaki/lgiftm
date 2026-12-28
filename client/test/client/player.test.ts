// Web Worker と時計の代わりに、呼び出しを記録する偽物を使う。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "../../build/dev/javascript/client/client/image_worker.ts";
import { createPlayer, type WorkerLike } from "../../build/dev/javascript/client/client/player.ts";

class FakePicture implements ImageBitmap {
  readonly width = 1;
  readonly height = 1;
  readonly name: string;
  closed = 0;
  constructor(name: string) {
    this.name = name;
  }
  close() {
    this.closed++;
  }
}

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike["onmessage"] = null;
  onerror: WorkerLike["onerror"] = null;
  isTerminated = false;
  readonly requests: Request[] = [];
  postMessage(request: Request) {
    this.requests.push(request);
  }
  terminate() {
    this.isTerminated = true;
  }
  respond(data: Response) {
    if (!this.isTerminated) this.onmessage?.(new MessageEvent("message", { data }));
  }
  fail() {
    this.onerror?.(
      Object.assign(new Event("error"), { message: "", filename: "", lineno: 0, colno: 0, error: new Error("a") }),
    );
  }
  // いちばん新しい要求に答える
  answer(name: string) {
    const picture = new FakePicture(name);
    const request = this.requests.at(-1);
    if (request?.kind === "frame") this.respond({ kind: "frame", id: request.id, picture });
    else this.respond({ kind: "opened", delays: [], picture });
    return picture;
  }
}

function fileOf(worker?: FakeWorker) {
  const request = worker?.requests[0];
  assert.ok(request && request.kind !== "frame");
  return request.file;
}

function create() {
  const workers: FakeWorker[] = [];
  const drawn: string[] = [];
  const results: string[] = [];
  let time = 0;
  let timers: { at: number; callback: () => void }[] = [];
  const player = createPlayer({
    createWorker() {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    draw: (picture) => drawn.push(picture instanceof FakePicture ? picture.name : "?"),
    now: () => time,
    schedule(callback, milliseconds) {
      const timer = { at: time + milliseconds, callback };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
  });
  return {
    workers,
    drawn,
    results,
    countTimers: () => timers.length,
    advance(milliseconds: number) {
      const end = time + milliseconds;
      for (;;) {
        const [timer] = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at);
        if (!timer) break;
        time = Math.max(time, timer.at);
        timers = timers.filter((other) => other !== timer);
        timer.callback();
      }
      time = end;
    },
    open: (name: string) =>
      player.open(new Blob(), (result) =>
        results.push(`${name} ${result.kind === "failed" ? result.reason : result.kind}`),
      ),
    showFrame: (index: number, wait: number) =>
      player.showFrame(index, wait, (isShown) => results.push(`${index} ${isShown}`)),
    exportGif: () => player.exportGif([5], (parts) => results.push(`exported ${parts?.length}`)),
    cancelExporting: player.cancelExporting,
    cancelOpening: player.cancelOpening,
    cancelShowing: player.cancelShowing,
  };
}

test("開いた画像の最初のコマを描く", () => {
  const { open, workers, drawn, results, countTimers } = create();
  open("a");
  assert.equal(workers[0]!.requests[0]!.kind, "open");
  const picture = workers[0]!.answer("a0");
  assert.deepEqual([drawn, results, picture.closed], [["a0"], ["a opened"], 1]);
  assert.equal(countTimers(), 0);
});

test("新しい画像を開けたら前の画像を捨て、開けなければ残す", () => {
  const { open, showFrame, workers, drawn, results, advance } = create();
  open("a");
  workers[0]!.answer("a0");
  open("b");
  workers[1]!.respond({ kind: "failed", reason: "unsupported" });
  open("c");
  workers[2]!.fail();
  assert.deepEqual(
    workers.map(({ isTerminated }) => isTerminated),
    [false, true, true],
  );
  // 前の画像は、続けて再生できる
  showFrame(1, 0);
  workers[0]!.answer("a1");
  advance(0);
  open("d");
  workers[3]!.answer("d0");
  assert.equal(workers[0]!.isTerminated, true);
  assert.deepEqual(drawn, ["a0", "a1", "d0"]);
  assert.deepEqual(results, ["a opened", "b unsupported", "c worker-failed", "1 true", "d opened"]);
});

test("開いている途中で、やめるか、別の画像を選べる", () => {
  const { open, cancelOpening, workers, results, countTimers } = create();
  open("a");
  open("b");
  assert.equal(workers[0]!.isTerminated, true);
  cancelOpening();
  assert.equal(workers[1]!.isTerminated, true);
  assert.deepEqual(results, []);
  assert.equal(countTimers(), 0);
});

test("10 秒たっても開けなければ、あきらめる", () => {
  const { open, workers, results, advance } = create();
  open("a");
  advance(9_999);
  assert.deepEqual(results, []);
  advance(1);
  assert.deepEqual(results, ["a too-slow"]);
  assert.equal(workers[0]!.isTerminated, true);
});

test("前のコマを描いてから、決めた時間がたつまで待って描く", () => {
  const { open, showFrame, workers, drawn, results, advance, countTimers } = create();
  open("a");
  workers[0]!.answer("a0");
  showFrame(1, 100);
  // 展開にかかった時間は、待つ時間に含める
  advance(30);
  workers[0]!.answer("a1");
  advance(69);
  assert.deepEqual(drawn, ["a0"]);
  advance(1);
  assert.deepEqual([drawn, results.at(-1)], [["a0", "a1"], "1 true"]);
  // 待つ時間より長くかかったら、すぐに描く
  showFrame(2, 100);
  advance(500);
  workers[0]!.answer("a2");
  advance(0);
  assert.deepEqual(drawn, ["a0", "a1", "a2"]);
  assert.equal(countTimers(), 0);
});

test("少し遅れたら次のコマで取り戻し、大きく遅れたら取り戻さない", () => {
  const { open, showFrame, workers, drawn, advance } = create();
  // 始まりの時刻が 0 ではないとき
  advance(1_000);
  open("a");
  workers[0]!.answer("a0");
  const draw = (index: number, delay: number) => {
    showFrame(index, 100);
    advance(delay);
    workers[0]!.answer(`a${index}`);
  };
  draw(1, 200);
  advance(0);
  // 100 ミリ秒の遅れを取り戻すので、待たない
  draw(2, 0);
  advance(0);
  assert.deepEqual(drawn, ["a0", "a1", "a2"]);
  draw(3, 201);
  advance(0);
  draw(4, 0);
  advance(99);
  assert.deepEqual(drawn, ["a0", "a1", "a2", "a3"]);
  advance(1);
  assert.deepEqual(drawn, ["a0", "a1", "a2", "a3", "a4"]);
});

test("取り消した後に届いたコマも、描くのを待っているコマも、描かずに捨てる", () => {
  const { open, showFrame, cancelShowing, workers, drawn, results, advance } = create();
  open("a");
  const [worker] = workers;
  worker!.answer("a0");
  showFrame(1, 100);
  cancelShowing();
  const late = worker!.answer("late");
  showFrame(1, 100);
  const waiting = worker!.answer("waiting");
  cancelShowing();
  // もう一度頼むと、前に頼んだ分は取り消す
  showFrame(1, 100);
  const replaced = worker!.answer("replaced");
  showFrame(1, 100);
  worker!.answer("a1");
  advance(100);
  assert.deepEqual(
    [drawn, results],
    [
      ["a0", "a1"],
      ["a opened", "1 true"],
    ],
  );
  assert.deepEqual([late.closed, waiting.closed, replaced.closed], [1, 1, 1]);
});

test("コマが 10 秒届かないか、Web Worker が失敗したら、失敗を返す", () => {
  const { open, showFrame, workers, drawn, results, advance, countTimers } = create();
  open("a");
  workers[0]!.answer("a0");
  showFrame(1, 100);
  advance(10_000);
  // あきらめた後に届いたコマは、描かない
  assert.equal(workers[0]!.answer("late").closed, 1);
  showFrame(2, 100);
  workers[0]!.fail();
  showFrame(3, 100);
  const id = workers[0]!.requests.flatMap((request) => (request.kind === "frame" ? [request.id] : [])).at(-1)!;
  // 前に頼んだコマの失敗は、関係がない
  workers[0]!.respond({ kind: "frame-failed", id: id - 1 });
  assert.deepEqual(results, ["a opened", "1 false", "2 false"]);
  workers[0]!.respond({ kind: "frame-failed", id });
  assert.deepEqual(results, ["a opened", "1 false", "2 false", "3 false"]);
  assert.deepEqual([drawn, countTimers()], [["a0"], 0]);
});

test("別の画像を開くと、描くのを待っていた前の画像のコマは描かない", () => {
  const { open, showFrame, workers, drawn, results, advance } = create();
  open("a");
  workers[0]!.answer("a0");
  showFrame(1, 100);
  workers[0]!.answer("a1");
  open("b");
  workers[1]!.answer("b0");
  advance(20_000);
  assert.deepEqual(
    [drawn, results],
    [
      ["a0", "b0"],
      ["a opened", "b opened"],
    ],
  );
});

test("出している画像のファイルを、別の Worker に渡して書き出す", () => {
  const { open, exportGif, showFrame, workers, drawn, results, advance } = create();
  exportGif();
  assert.equal(workers.length, 0);
  open("a");
  workers[0]!.answer("a0");
  exportGif();
  assert.deepEqual(workers[1]!.requests, [{ kind: "export", file: new Blob(), delays: [5] }]);
  assert.equal(fileOf(workers[1]), fileOf(workers[0]));
  // 書き出している間も再生でき、時間がかかっても待つ
  showFrame(1, 100);
  workers[0]!.answer("a1");
  advance(60_000);
  assert.deepEqual(drawn, ["a0", "a1"]);
  workers[1]!.respond({ kind: "exported", parts: [new Uint8Array(1), new Uint8Array(1)] });
  assert.deepEqual(results, ["a opened", "1 true", "exported 2"]);
  assert.deepEqual([workers[0]!.isTerminated, workers[1]!.isTerminated], [false, true]);

  open("b");
  workers[2]!.answer("b0");
  exportGif();
  assert.notEqual(fileOf(workers[2]), fileOf(workers[0]));
  assert.equal(fileOf(workers[3]), fileOf(workers[2]));
});

test("書き出しの失敗を返し、取り消すか、もう一度頼むと、前の分をやめる", () => {
  const { open, exportGif, cancelExporting, workers, results } = create();
  open("a");
  workers[0]!.answer("a0");
  exportGif();
  workers[1]!.respond({ kind: "export-failed" });
  exportGif();
  workers[2]!.fail();
  assert.deepEqual(results, ["a opened", "exported undefined", "exported undefined"]);
  exportGif();
  exportGif();
  assert.equal(workers[3]!.isTerminated, true);
  assert.equal(workers[4]!.isTerminated, false);
  cancelExporting();
  assert.equal(workers[4]!.isTerminated, true);
  assert.equal(results.length, 3);
});
