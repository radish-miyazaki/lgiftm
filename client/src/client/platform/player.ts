// Web Worker とのやり取りと、コマを出す時刻の管理。

// 開けない理由のうち、画像の中身で決まるもの
export type Reason = "unsupported" | "broken" | "too-many-pixels" | "too-many-frames" | "too-narrow";
export type Request =
  | { kind: "open"; file: Blob }
  | { kind: "frame"; id: number; index: number }
  // delays は、書き出すコマの時間（1/100 秒）
  | { kind: "export"; file: Blob; delays: number[] };
export type Response =
  // delays は、ファイルに書かれたコマの時間（1/100 秒）。静止画では空
  | { kind: "opened"; delays: number[]; picture: ImageBitmap }
  | { kind: "failed"; reason: Reason }
  | { kind: "frame"; id: number; picture: ImageBitmap }
  | { kind: "frame-failed"; id: number }
  // parts をつなげると、1 つの GIF になる
  | { kind: "exported"; parts: Uint8Array<ArrayBuffer>[] }
  | { kind: "export-failed" };

type OpenResult = Extract<Response, { kind: "opened" | "failed" }> | { kind: "too-slow" } | { kind: "worker-failed" };

// Worker のうち、使うものだけ
export type WorkerLike = {
  postMessage(request: Request): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<Response>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

type Options = {
  createWorker: () => WorkerLike;
  draw: (picture: ImageBitmap) => void;
  now: () => number;
  // 呼ぶと取り消せる関数を返す
  schedule: (callback: () => void, milliseconds: number) => () => void;
};

// 返事が来ないときに、あきらめるまでの時間
const TIMEOUT = 10_000;
// コマがこれより遅れたら、追いつこうとせずに、その時刻から続ける
const MAX_LAG = 100;

export function createPlayer({ createWorker, draw, now, schedule }: Options) {
  let shown: { worker: WorkerLike; file: Blob } | undefined;
  // 出しているコマが始まった時刻
  let startedAt = 0;
  let cancelOpening = () => {};
  let cancelShowing = () => {};
  let cancelExporting = () => {};
  let lastId = 0;

  function show(picture: ImageBitmap, dueAt: number) {
    draw(picture);
    picture.close();
    // タイマーの小さな遅れが積もらないように、予定の時刻から数える
    startedAt = now() - dueAt > MAX_LAG ? now() : dueAt;
  }

  // 前の画像は、新しい画像を開けたときにだけ捨てる
  function open(file: Blob, onResult: (result: OpenResult) => void) {
    cancelOpening();
    const worker = createWorker();
    const cancelTimeout = schedule(() => finish({ kind: "too-slow" }), TIMEOUT);
    cancelOpening = () => {
      cancelTimeout();
      if (worker !== shown?.worker) worker.terminate();
    };
    const finish = (result: OpenResult) => {
      if (result.kind === "opened") {
        cancelShowing();
        shown?.worker.terminate();
        shown = { worker, file };
        show(result.picture, now());
      }
      cancelOpening();
      onResult(result);
    };
    worker.onmessage = ({ data }) => {
      if (data.kind === "opened" || data.kind === "failed") finish(data);
    };
    worker.onerror = () => finish({ kind: "worker-failed" });
    worker.postMessage({ kind: "open", file });
  }

  // 前のコマが始まってから wait ミリ秒たったら、コマを出す。後から呼ぶと、前に頼んだ分は取り消す
  function showFrame(index: number, wait: number, onResult: (isShown: boolean) => void) {
    cancelShowing();
    if (!shown) return;
    const { worker } = shown;
    const id = ++lastId;
    let cancelTimer = schedule(() => finish(false), TIMEOUT);
    cancelShowing = () => {
      cancelTimer();
      cancelShowing = () => {};
      lastId++;
    };
    const finish = (isShown: boolean) => {
      cancelShowing();
      onResult(isShown);
    };
    worker.onmessage = ({ data }) => {
      if (data.kind === "frame-failed" && data.id === lastId) finish(false);
      if (data.kind !== "frame") return;
      const { picture } = data;
      if (data.id !== lastId) return picture.close();
      cancelTimer();
      const dueAt = startedAt + wait;
      const cancelDrawing = schedule(() => {
        show(picture, dueAt);
        finish(true);
      }, dueAt - now());
      cancelTimer = () => {
        cancelDrawing();
        picture.close();
      };
    };
    worker.onerror = () => finish(false);
    worker.postMessage({ kind: "frame", id, index });
  }

  // 出している画像に文字を載せた GIF を作る。delays は、コマの時間（1/100 秒）。作れなければ、undefined を渡す。
  // 作っている間も再生できるように、別の Worker を使う。後から呼ぶと、前に頼んだ分は取り消す
  function exportGif(delays: number[], onResult: (parts: Uint8Array<ArrayBuffer>[] | undefined) => void) {
    cancelExporting();
    if (!shown) return;
    const worker = createWorker();
    cancelExporting = () => worker.terminate();
    const finish = (parts?: Uint8Array<ArrayBuffer>[]) => {
      worker.terminate();
      onResult(parts);
    };
    worker.onmessage = ({ data }) => {
      if (data.kind === "exported") finish(data.parts);
      if (data.kind === "export-failed") finish();
    };
    worker.onerror = () => finish();
    worker.postMessage({ kind: "export", file: shown.file, delays });
  }

  return {
    open,
    showFrame,
    exportGif,
    cancelOpening: () => cancelOpening(),
    cancelShowing: () => cancelShowing(),
    cancelExporting: () => cancelExporting(),
  };
}
