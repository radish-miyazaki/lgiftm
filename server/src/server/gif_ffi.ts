// GIF のブロックの並びを、範囲ごとに、前の範囲の続きから 1 回だけ読む。画像データは飛ばす。
import {
  type BitArray,
  BitArray$BitArray$data,
  List$Empty,
  List$NonEmpty,
  type Result,
  Result$Error,
  Result$Ok,
} from "../gleam.mjs";
import {
  type Frame$,
  Frame$Frame,
  type GifError$,
  GifError$NotGif,
  GifError$TooManyFrames,
  GifError$TrailingData,
  GifError$Truncated,
  GifError$UnexpectedByte,
  type Progress$,
  Progress$Progress,
  Progress$Progress$frame_count,
  Progress$Progress$height,
  Progress$Progress$is_in_image,
  Progress$Progress$offset,
  Progress$Progress$width,
  type Section$,
  Section$Section,
} from "./gif.mjs";

const encode = (text: string) => new TextEncoder().encode(text);

const SIGNATURE = encode("GIF89a");
// 無限にくり返す Application Extension
const LOOP = Uint8Array.of(0x21, 0xff, 11, ...encode("NETSCAPE2.0"), 3, 1, 0, 0, 0);
// Graphic Control Extension の先頭。後ろに、フラグ、遅延時間（2 バイト）、透明色の番号が続く
const GRAPHIC_CONTROL = Uint8Array.of(0x21, 0xf9, 4);
const IMAGE_DESCRIPTOR = Uint8Array.of(0x2c);
const BLOCK_TERMINATOR = Uint8Array.of(0);
const TRAILER = 0x3b;
const MAX_SUB_BLOCK = 255;
// Graphic Control Extension から、画像データの最初の 1 バイトまでの、いちばん長い場合
const MAX_FRAME_HEAD = 8 + 10 + 768 + 1 + 1;

// カラーテーブルの長さ（バイト）。フラグの最上位ビットが 0 なら、テーブルはない
const colorTableLength = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);

export function read(
  input: BitArray,
  progress: Progress$,
  fileSize: number,
  maxFrames: number,
): Result<Section$, GifError$> {
  const view = BitArray$BitArray$data(input);
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const { length } = bytes;
  // ファイルの中での、範囲の先頭の位置
  const base = Progress$Progress$offset(progress);
  const isLast = base + length >= fileSize;
  let width = Progress$Progress$width(progress);
  let height = Progress$Progress$height(progress);
  let frameCount = Progress$Progress$frame_count(progress);
  let isInImage = Progress$Progress$is_in_image(progress);
  const frames: Frame$[] = [];
  // 範囲の中での位置
  let at = 0;

  const fail = (error: GifError$) => Result$Error<Section$, GifError$>(error);
  // at の手前までを確かめ終えた範囲として返す
  function complete(): Result<Section$, GifError$> {
    if (at === 0) throw new Error("範囲が短く、先に進めない");
    const next = Progress$Progress(base + at, width, height, frameCount, isInImage);
    const list = frames.reduceRight((tail, frame) => List$NonEmpty(frame, tail), List$Empty<Frame$>());
    return Result$Ok(Section$Section(next, list));
  }

  // start から expected のとおりに並んでいなければ、その理由を返す
  function findMismatch(start: number, expected: Uint8Array): GifError$ | undefined {
    for (const [i, byte] of expected.entries()) {
      if (start + i >= length) return GifError$Truncated();
      if (bytes[start + i] !== byte) return GifError$UnexpectedByte(base + start + i);
    }
    return undefined;
  }

  if (base === 0) {
    if (findMismatch(0, SIGNATURE)) return fail(GifError$NotGif());
    if (length < 13) return fail(GifError$Truncated());
    width = view.getUint16(6, true);
    height = view.getUint16(8, true);
    at = 13 + colorTableLength(view.getUint8(10));
    const loop = findMismatch(at, LOOP);
    if (loop) return fail(loop);
    at += LOOP.length;
  }

  for (;;) {
    if (isInImage) {
      // 画像データのサブブロック。255 バイト未満にできるのは、最後の 1 つだけ
      while (bytes[at] === MAX_SUB_BLOCK) at += 1 + MAX_SUB_BLOCK;
      const last = bytes[at];
      if (!isLast && (last === undefined || at + 1 + last >= length)) {
        // 続きがファイルの終わりを超えていれば、次の範囲はない
        return base + at < fileSize ? complete() : fail(GifError$Truncated());
      }
      if (last === undefined) return fail(GifError$Truncated());
      const dataEnd = last > 0 ? at + 1 + last : at;
      const end = findMismatch(dataEnd, BLOCK_TERMINATOR);
      if (end) return fail(end);
      at = dataEnd + 1;
      isInImage = false;
    }
    if (!isLast && at + MAX_FRAME_HEAD > length) return complete();
    if (bytes[at] === TRAILER) {
      if (base + at + 1 < fileSize) return fail(GifError$TrailingData());
      at++;
      return complete();
    }
    if (at >= length) return fail(GifError$Truncated());
    if (frameCount === maxFrames) return fail(GifError$TooManyFrames());

    const control =
      findMismatch(at, GRAPHIC_CONTROL) ??
      findMismatch(at + 7, BLOCK_TERMINATOR) ??
      findMismatch(at + 8, IMAGE_DESCRIPTOR);
    if (control) return fail(control);
    at += 9;

    if (at + 9 > length) return fail(GifError$Truncated());
    const [x, y] = [view.getUint16(at, true), view.getUint16(at + 2, true)];
    frames.push(Frame$Frame(x, y, view.getUint16(at + 4, true), view.getUint16(at + 6, true)));
    frameCount++;
    // 9 バイト目がフラグ。カラーテーブルの後に、LZW の最小符号サイズが 1 バイトある
    at += 9 + colorTableLength(view.getUint8(at + 8)) + 1;
    if (bytes[at] === 0) return fail(GifError$UnexpectedByte(base + at));
    isInImage = true;
  }
}
