// Web Worker の入口を、大きさだけを持つ偽の Canvas で動かす。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Request, Response } from "../../build/dev/javascript/client/client/image_worker.ts";

type FakeImage = { width: number; height: number };
const responses: Response[] = [];
const worker: { onmessage?: (event: { data: Request }) => Promise<void>; postMessage: (response: Response) => void } = {
  postMessage: (response) => responses.push(response),
};
let resizeWidth: number | undefined;
let isBroken = false;

Object.assign(globalThis, {
  self: worker,
  ImageData: class {},
  OffscreenCanvas: class {
    readonly width: number;
    readonly height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      return {
        putImageData() {
          if (isBroken) throw new Error("描けない");
        },
        drawImage() {},
      };
    }
    transferToImageBitmap = (): FakeImage => ({ width: this.width, height: this.height });
  },
  // 向きの情報で、縦と横が入れ替わる写真として読む
  createImageBitmap(_: Blob, options: { resizeWidth?: number }) {
    resizeWidth = options.resizeWidth;
    return Promise.resolve({ width: 480, height: 640, close() {} });
  },
});
await import("../../build/dev/javascript/client/client/image_worker.ts");

async function send(data: Request) {
  await worker.onmessage!({ data });
  const response = responses.pop()!;
  assert.equal(responses.length, 0);
  if (!("picture" in response)) return response;
  const { width, height } = response.picture;
  return { ...response, picture: `${width}x${height}` };
}

// 1000x500、2 コマ。コマは左上の 1 画素だけ
const frame = (delay: number) => [0x21, 0xf9, 4, 0, delay, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
const gif = new Blob([
  Uint8Array.from([
    ...[...new TextEncoder().encode("GIF89a"), 0xe8, 3, 0xf4, 1, 0x80, 0, 0, 0, 0, 0, 255, 255, 255],
    ...[...frame(5), ...frame(20), 0x3b],
  ]),
]);

test("GIF を開き、頼まれたコマを縮めて返す", async () => {
  assert.deepEqual(await send({ kind: "frame", id: 1, index: 0 }), { kind: "frame-failed", id: 1 });
  assert.deepEqual(await send({ kind: "open", file: gif }), { kind: "opened", delays: [5, 20], picture: "480x240" });
  assert.deepEqual(await send({ kind: "frame", id: 7, index: 1 }), { kind: "frame", id: 7, picture: "480x240" });
  // 残していないコマを作れなければ、失敗を返す
  assert.deepEqual(await send({ kind: "frame", id: 8, index: 2 }), { kind: "frame-failed", id: 8 });
  isBroken = true;
  assert.deepEqual(await send({ kind: "open", file: gif }), { kind: "failed", reason: "broken" });
});

test("向きで縦と横が入れ替わる写真を、縮めて返す", async () => {
  const png = [0x89, ...new TextEncoder().encode("PNG\r\n\x1a\n"), 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 4, 0, 0, 0, 3, 0];
  const file = new Blob([Uint8Array.from(png)]);
  assert.deepEqual(await send({ kind: "open", file }), { kind: "opened", delays: [], picture: "360x480" });
  assert.equal(resizeWidth, 480);
});

test("読めないファイルは、理由を返す", async () => {
  assert.deepEqual(await send({ kind: "open", file: new Blob(["a"]) }), { kind: "failed", reason: "unsupported" });
});
