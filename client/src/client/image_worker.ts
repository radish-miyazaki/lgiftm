// Web Worker の入口。開いた画像を調べ、頼まれたコマを、表示する大きさに縮めて返す。
import { createFrames } from "./frames.ts";
import { compose, type Gif } from "./gif_reader.ts";
import { type ImageFileLimits, inspect, type Reason } from "./image_file.ts";
import { fit_preview } from "./output.mjs";
import { max_aspect_ratio, max_gif_frames, max_gif_pixels, max_still_pixels } from "./source.mjs";

export type Request = { kind: "open"; file: Blob } | { kind: "frame"; id: number; index: number };
export type Response =
  // delays は、ファイルに書かれたコマの時間（1/100 秒）。静止画では空
  | { kind: "opened"; delays: number[]; picture: ImageBitmap }
  | { kind: "failed"; reason: Reason }
  | { kind: "frame"; id: number; picture: ImageBitmap }
  | { kind: "frame-failed"; id: number };

const LIMITS: ImageFileLimits = {
  gif: { pixels: max_gif_pixels, frames: max_gif_frames },
  stillPixels: max_still_pixels,
  aspectRatio: max_aspect_ratio,
};
const KEPT_BYTES = 64 * 1024 * 1024;

const respond = (response: Response) => self.postMessage(response);

let getFrame = (index: number): ImageBitmap => {
  throw new Error(`GIF を開く前に、${index} 番のコマを頼まれた`);
};

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.kind === "open") respond(await open(data.file));
    else respond({ kind: "frame", id: data.id, picture: getFrame(data.index) });
  } catch (error) {
    // async 関数の例外は、Worker の error イベントにならないので、返事で知らせる
    console.error("画像を読めない", error);
    respond(data.kind === "open" ? { kind: "failed", reason: "broken" } : { kind: "frame-failed", id: data.id });
  }
};

async function open(file: Blob): Promise<Response> {
  const image = inspect(new Uint8Array(await file.arrayBuffer()), LIMITS);
  if (image.kind === "failed") return image;
  if (image.kind === "still") return { kind: "opened", delays: [], picture: await readStill(file, image) };
  getFrame = createGetFrame(image.gif);
  return { kind: "opened", delays: image.gif.frames.map(({ delay }) => delay), picture: getFrame(0) };
}

function createCanvas(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas を使えない");
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

function createGetFrame(gif: Gif) {
  const [width, height] = fit_preview(gif.width, gif.height);
  const full = createCanvas(gif.width, gif.height);
  const shrunk = createCanvas(width, height);
  return createFrames({
    decode: () => compose(gif),
    copy(screen) {
      full.context.putImageData(new ImageData(screen, gif.width, gif.height), 0, 0);
      shrunk.context.drawImage(full.canvas, 0, 0, width, height);
      // 画像を取り出すと、Canvas は空に戻る
      return shrunk.canvas.transferToImageBitmap();
    },
    discard: (picture) => picture.close(),
    capacity: Math.max(1, Math.floor(KEPT_BYTES / (width * height * 4))),
  });
}

async function readStill(file: Blob, { width, height }: { width: number; height: number }) {
  // 写真の向きで縦と横が入れ替わっても足りる幅まで、読みながら縮める
  const [fitted] = fit_preview(Math.max(width, height), Math.min(width, height));
  const options = Math.max(width, height) > fitted ? { resizeWidth: fitted, resizeQuality: "high" as const } : {};
  const picture = await createImageBitmap(file, options);
  const [toWidth, toHeight] = fit_preview(picture.width, picture.height);
  const { canvas, context } = createCanvas(toWidth, toHeight);
  context.drawImage(picture, 0, 0, toWidth, toHeight);
  picture.close();
  return canvas.transferToImageBitmap();
}
