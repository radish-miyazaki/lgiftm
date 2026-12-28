// 開いたファイルの種類と大きさを、中身から調べる。画素は展開しない。
import { type Gif, type GifError, read } from "./gif_reader.ts";

export type ImageFileLimits = {
  gif: { pixels: number; frames: number };
  stillPixels: number;
  // 長辺が、短辺の何倍までか
  aspectRatio: number;
};

export type Reason = "unsupported" | "broken" | "too-many-pixels" | "too-many-frames" | "too-narrow";
type Size = { width: number; height: number };
export type ImageFile =
  { kind: "gif"; gif: Gif } | { kind: "still"; width: number; height: number } | { kind: "failed"; reason: Reason };

const GIF_REASONS: Record<GifError["kind"], Reason> = {
  "not-gif": "unsupported",
  truncated: "broken",
  broken: "broken",
  "no-frames": "broken",
  "too-many-pixels": "too-many-pixels",
  "too-many-frames": "too-many-frames",
};

const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n";
const JPEG_SIGNATURE = "\xff\xd8\xff";

// SOF と同じ範囲の番号だが、ほかの内容のブロック
const NOT_SOF = new Set([0xc4, 0xc8, 0xcc]);

const failed = (reason: Reason): ImageFile => ({ kind: "failed", reason });

export function inspect(bytes: Uint8Array, limits: ImageFileLimits): ImageFile {
  const isNarrow = ({ width, height }: Size) => Math.max(width, height) > Math.min(width, height) * limits.aspectRatio;

  const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (text(0, 4) === "GIF8") {
    const result = read(bytes, limits.gif);
    if ("error" in result) return failed(GIF_REASONS[result.error.kind]);
    return isNarrow(result.gif) ? failed("too-narrow") : { kind: "gif", gif: result.gif };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size: Size | undefined;
  try {
    if (text(0, 8) === PNG_SIGNATURE) size = { width: view.getUint32(16), height: view.getUint32(20) };
    else if (text(0, 3) === JPEG_SIGNATURE) size = readJpegSize(view);
    else if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") size = readWebpSize(view, text(12, 16));
    else return failed("unsupported");
  } catch (error) {
    // ファイルの終わりより後ろを読んだ
    if (!(error instanceof RangeError)) throw error;
  }
  if (!size || size.width === 0 || size.height === 0) return failed("broken");
  if (size.width * size.height > limits.stillPixels) return failed("too-many-pixels");
  return isNarrow(size) ? failed("too-narrow") : { kind: "still", ...size };
}

// 大きさは SOF のブロックにある。写真の向きは反映しないので、表示では縦と横が入れ替わることがある
function readJpegSize(view: DataView): Size | undefined {
  let offset = 2;
  for (;;) {
    if (view.getUint8(offset) !== 0xff) return undefined;
    const marker = view.getUint8(offset + 1);
    // ブロックの前には、0xff がいくつ続いてもよい
    if (marker === 0xff) {
      offset++;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && !NOT_SOF.has(marker))
      return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    // 画像のデータか終わりが先に来た
    if (marker === 0xda || marker === 0xd9) return undefined;
    offset += 2 + view.getUint16(offset + 2);
  }
}

function readWebpSize(view: DataView, chunk: string): Size | undefined {
  if (chunk === "VP8 ") {
    // 上の 2 ビットは、拡大の指定
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (chunk === "VP8L") {
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    const readUint24 = (offset: number) => view.getUint16(offset, true) | (view.getUint8(offset + 2) << 16);
    return { width: readUint24(24) + 1, height: readUint24(27) + 1 };
  }
  return undefined;
}
