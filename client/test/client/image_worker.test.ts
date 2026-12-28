// Web Worker の入口を、大きさだけを持つ偽の Canvas で動かす。
import assert from "node:assert/strict";
import { test } from "node:test";
import { compose, read } from "../../build/dev/javascript/client/client/gif/gif_reader.ts";
import type { Request, Response } from "../../build/dev/javascript/client/client/platform/player.ts";

type FakeImage = { width: number; height: number };
const responses: Response[] = [];
const worker: { onmessage?: (event: { data: Request }) => Promise<void>; postMessage: (response: Response) => void } = {
  postMessage: (response) => responses.push(response),
};
let resizeWidth: number | undefined;
let isBroken = false;
const calls: string[] = [];
const record = (name: string) => () => void calls.push(name);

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
      const context = {
        fillStyle: "#000",
        font: "",
        putImageData() {
          if (isBroken) throw new Error("描けない");
        },
        drawImage: record("drawImage"),
        fillRect: () => calls.push(`fillRect ${context.fillStyle}`),
        strokeText: record("strokeText"),
        fillText: () => calls.push(`fillText ${Math.round(Number(/ (\S+)px /.exec(context.font)![1]))}`),
        measureText: () => ({
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: 200,
          actualBoundingBoxAscent: 70,
          actualBoundingBoxDescent: 0,
        }),
        // 頼まれるたびに、違う明るさの画像を返す
        getImageData(_x: number, _y: number, width: number, height: number) {
          record("getImageData")();
          return { data: new Uint8ClampedArray(width * height * 4).fill(40 * (calls.length / 5)) };
        },
      };
      return context;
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
const head = [...new TextEncoder().encode("GIF89a"), 0xe8, 3, 0xf4, 1, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
const gif = new Blob([Uint8Array.from([...head, ...frame(5), ...frame(20), 0x3b])]);
const oneFrame = new Blob([Uint8Array.from([...head, ...frame(5), 0x3b])]);

const signature = [0x89, ...new TextEncoder().encode("PNG\r\n\x1a\n")];
const png = new Blob([Uint8Array.from([...signature, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 4, 0, 0, 0, 3, 0])]);

test("GIF を開き、頼まれたコマを縮めて返す", async () => {
  assert.deepEqual(await send({ kind: "frame", id: 1, index: 0 }), { kind: "frame-failed", id: 1 });
  assert.deepEqual(await send({ kind: "open", file: gif }), { kind: "opened", delays: [5, 20], picture: "480x240" });
  assert.deepEqual(await send({ kind: "frame", id: 7, index: 1 }), { kind: "frame", id: 7, picture: "480x240" });
  // 残していないコマを作れなければ、失敗を返す
  assert.deepEqual(await send({ kind: "frame", id: 8, index: 2 }), { kind: "frame-failed", id: 8 });
  isBroken = true;
  assert.deepEqual(await send({ kind: "open", file: gif }), { kind: "failed", reason: "broken" });
});

async function exportGif(file: Blob, delays: number[]) {
  calls.length = 0;
  await worker.onmessage!({ data: { kind: "export", file, delays } });
  const response = responses.pop();
  if (response?.kind !== "exported") return response;
  const result = read(new Uint8Array(await new Blob(response.parts).arrayBuffer()), { pixels: 1e6, frames: 10 });
  assert.ok("gif" in result);
  const { width, height, frames } = result.gif;
  const colors: (number | undefined)[] = [];
  for (const [red] of compose(result.gif)) colors.push(red);
  return { size: `${width}x${height}`, delays: frames.map(({ delay }) => delay), colors };
}

test("GIF の全部のコマに文字を描き、渡した時間で書き出す", async () => {
  isBroken = false;
  assert.deepEqual(await exportGif(gif, [10, 20]), { size: "480x240", delays: [10, 20], colors: [40, 80] });
  // 文字は、高さ 240 の画像に合わせた大きさになる
  const each = ["fillRect #000", "drawImage", "strokeText", "fillText 112", "getImageData"];
  assert.deepEqual(calls, [...each, ...each]);
  assert.deepEqual(await exportGif(oneFrame, [240]), { size: "480x240", delays: [240], colors: [40] });
  // 時間の数が、コマの数より多い
  assert.deepEqual(await exportGif(gif, [10, 20, 30]), { kind: "export-failed" });
  assert.deepEqual(await exportGif(new Blob(["a"]), [10]), { kind: "export-failed" });
});

test("向きで縦と横が入れ替わる写真を、縮めて返す", async () => {
  assert.deepEqual(await send({ kind: "open", file: png }), { kind: "opened", delays: [], picture: "360x480" });
  assert.equal(resizeWidth, 480);
});

test("静止画に文字を描いて、1 コマの GIF にする", async () => {
  assert.deepEqual(await exportGif(png, [240]), { size: "360x480", delays: [240], colors: [40] });
  // 文字は、幅 360 の画像に合わせた大きさになる
  assert.deepEqual(calls, ["fillRect #000", "drawImage", "strokeText", "fillText 120", "getImageData"]);
});

test("読めないファイルは、理由を返す", async () => {
  assert.deepEqual(await send({ kind: "open", file: new Blob(["a"]) }), { kind: "failed", reason: "unsupported" });
});
