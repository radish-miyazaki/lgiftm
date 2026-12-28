// Web Worker の入口。開いた画像を調べて、頼まれたコマを表示する大きさに縮めて返すか、文字を載せた GIF を作る。
import { drawCaption } from "./caption.ts";
import { createFrames } from "./frames.ts";
import { compose, type Gif } from "./gif_reader.ts";
import { type Picture, write } from "./gif_writer.ts";
import { type ImageFileLimits, inspect, type Reason } from "./image_file.ts";
import { fit_preview } from "./output.mjs";
import { max_aspect_ratio, max_gif_frames, max_gif_pixels, max_still_pixels } from "./source.mjs";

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

const LIMITS: ImageFileLimits = {
  gif: { pixels: max_gif_pixels, frames: max_gif_frames },
  stillPixels: max_still_pixels,
  aspectRatio: max_aspect_ratio,
};
const KEPT_BYTES = 64 * 1024 * 1024;
const COLORS = 256;

const respond = (response: Response) => self.postMessage(response);

let getFrame = (index: number): ImageBitmap => {
  throw new Error(`GIF を開く前に、${index} 番のコマを頼まれた`);
};

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    respond(await answer(data));
  } catch (error) {
    // async 関数の例外は、Worker の error イベントにならないので、返事で知らせる
    console.error("画像を処理できない", error);
    respond(answerFailure(data));
  }
};

async function answer(request: Request): Promise<Response> {
  if (request.kind === "open") return open(request.file);
  if (request.kind === "export") return exportGif(request.file, request.delays);
  return { kind: "frame", id: request.id, picture: getFrame(request.index) };
}

function answerFailure(request: Request): Response {
  if (request.kind === "open") return { kind: "failed", reason: "broken" };
  if (request.kind === "export") return { kind: "export-failed" };
  return { kind: "frame-failed", id: request.id };
}

const inspectFile = async (file: Blob) => inspect(new Uint8Array(await file.arrayBuffer()), LIMITS);

async function open(file: Blob): Promise<Response> {
  const image = await inspectFile(file);
  if (image.kind === "failed") return image;
  if (image.kind === "still") {
    const { canvas } = await readStill(file, image);
    return { kind: "opened", delays: [], picture: canvas.transferToImageBitmap() };
  }
  getFrame = createGetFrame(image.gif);
  return { kind: "opened", delays: image.gif.frames.map(({ delay }) => delay), picture: getFrame(0) };
}

async function exportGif(file: Blob, delays: number[]): Promise<Response> {
  const image = await inspectFile(file);
  if (image.kind === "failed") throw new Error(`書き出す画像を読めない: ${image.reason}`);
  const { canvas, context, drawNext } =
    image.kind === "still" ? { ...(await readStill(file, image)), drawNext() {} } : createDrawNext(image.gif);
  const { width, height } = canvas;

  function* drawPictures(): Generator<Picture> {
    for (const delay of delays) {
      drawNext();
      drawCaption(context, width, height);
      yield { pixels: context.getImageData(0, 0, width, height).data, delay };
    }
  }
  return { kind: "exported", parts: [...write({ width, height, colors: COLORS }, drawPictures())] };
}

function createDrawNext(gif: Gif) {
  const { canvas, context, shrink } = createShrinker(gif);
  const screens = compose(gif);
  function drawNext() {
    const { value } = screens.next();
    if (!value) throw new Error("GIF のコマが足りない");
    shrink(value);
  }
  return { canvas, context, drawNext };
}

function createCanvas(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas を使えない");
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

// 画面の全体を、表示する大きさに縮めて描く
function createShrinker(gif: Gif) {
  const [width, height] = fit_preview(gif.width, gif.height);
  const full = createCanvas(gif.width, gif.height);
  const { canvas, context } = createCanvas(width, height);
  function shrink(screen: Uint8ClampedArray<ArrayBuffer>) {
    full.context.putImageData(new ImageData(screen, gif.width, gif.height), 0, 0);
    // 透明な所に、前のコマを残さない
    context.fillStyle = "#000";
    context.fillRect(0, 0, width, height);
    context.drawImage(full.canvas, 0, 0, width, height);
  }
  return { canvas, context, shrink };
}

function createGetFrame(gif: Gif) {
  const { canvas, shrink } = createShrinker(gif);
  return createFrames({
    decode: () => compose(gif),
    copy(screen) {
      shrink(screen);
      return canvas.transferToImageBitmap();
    },
    discard: (picture) => picture.close(),
    capacity: Math.max(1, Math.floor(KEPT_BYTES / (canvas.width * canvas.height * 4))),
  });
}

async function readStill(file: Blob, { width, height }: { width: number; height: number }) {
  // 写真の向きで縦と横が入れ替わっても足りる幅まで、読みながら縮める
  const [fitted] = fit_preview(Math.max(width, height), Math.min(width, height));
  const options = Math.max(width, height) > fitted ? { resizeWidth: fitted, resizeQuality: "high" as const } : {};
  const picture = await createImageBitmap(file, options);
  const [toWidth, toHeight] = fit_preview(picture.width, picture.height);
  const { canvas, context } = createCanvas(toWidth, toHeight);
  context.fillRect(0, 0, toWidth, toHeight);
  context.drawImage(picture, 0, 0, toWidth, toHeight);
  picture.close();
  return { canvas, context };
}
