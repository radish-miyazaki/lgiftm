// GIF のブロックの並びを、先頭から 1 回だけ読む。画像データは飛ばす。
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
  type Structure$,
  Structure$Structure,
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

// カラーテーブルの長さ（バイト）。フラグの最上位ビットが 0 なら、テーブルはない
const colorTableLength = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);

export function read(input: BitArray, maxFrames: number): Result<Structure$, GifError$> {
  const view = BitArray$BitArray$data(input);
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const { length } = bytes;
  const fail = (error: GifError$) => Result$Error<Structure$, GifError$>(error);

  // offset から expected のとおりに並んでいなければ、その理由を返す
  function findMismatch(offset: number, expected: Uint8Array): GifError$ | undefined {
    for (const [i, byte] of expected.entries()) {
      if (offset + i >= length) return GifError$Truncated();
      if (bytes[offset + i] !== byte) return GifError$UnexpectedByte(offset + i);
    }
    return undefined;
  }

  if (findMismatch(0, SIGNATURE)) return fail(GifError$NotGif());
  if (length < 13) return fail(GifError$Truncated());
  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  let offset = 13 + colorTableLength(view.getUint8(10));

  const loop = findMismatch(offset, LOOP);
  if (loop) return fail(loop);
  offset += LOOP.length;

  const frames: Frame$[] = [];
  while (bytes[offset] !== TRAILER) {
    if (offset >= length) return fail(GifError$Truncated());
    if (frames.length === maxFrames) return fail(GifError$TooManyFrames());

    const control =
      findMismatch(offset, GRAPHIC_CONTROL) ??
      findMismatch(offset + 7, BLOCK_TERMINATOR) ??
      findMismatch(offset + 8, IMAGE_DESCRIPTOR);
    if (control) return fail(control);
    offset += 9;

    if (offset + 9 > length) return fail(GifError$Truncated());
    const [x, y] = [view.getUint16(offset, true), view.getUint16(offset + 2, true)];
    frames.push(Frame$Frame(x, y, view.getUint16(offset + 4, true), view.getUint16(offset + 6, true)));
    // 9 バイト目がフラグ。カラーテーブルの後に、LZW の最小符号サイズが 1 バイトある
    offset += 9 + colorTableLength(view.getUint8(offset + 8)) + 1;

    // 画像データのサブブロック。255 バイト未満にできるのは、最後の 1 つだけ
    if (bytes[offset] === 0) return fail(GifError$UnexpectedByte(offset));
    while (bytes[offset] === MAX_SUB_BLOCK) offset += 1 + MAX_SUB_BLOCK;
    const last = bytes[offset];
    if (last === undefined) return fail(GifError$Truncated());
    if (last > 0) offset += 1 + last;
    const end = findMismatch(offset, BLOCK_TERMINATOR);
    if (end) return fail(end);
    offset += 1;
  }
  if (offset + 1 < length) return fail(GifError$TrailingData());
  const list = frames.reduceRight((tail, frame) => List$NonEmpty(frame, tail), List$Empty<Frame$>());
  return Result$Ok(Structure$Structure(width, height, list));
}
