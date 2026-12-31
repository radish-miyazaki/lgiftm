// GIF のブロックの並びを、範囲ごとに、前の範囲の続きから 1 回だけ読む。画像データは飛ばす。
import { type BitArray, BitArray$BitArray$data, List$Empty, List$NonEmpty } from "../../gleam.mjs";
import {
  type BlockError$,
  BlockError$NotGif,
  BlockError$TooManyFrames,
  BlockError$TrailingData,
  BlockError$Truncated,
  BlockError$UnexpectedByte,
  type Frame$,
  Frame$Frame,
  type Progress$,
  Progress$Progress,
  Progress$Progress$frame_count,
  Progress$Progress$height,
  Progress$Progress$is_in_image,
  Progress$Progress$offset,
  Progress$Progress$width,
  type Reading$,
  Reading$Invalid,
  Reading$Section,
} from "./gif_blocks.mjs";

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

export function read(input: BitArray, progress: Progress$, fileSize: number, maxFrames: number): Reading$ {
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

  const fail = (error: BlockError$) => Reading$Invalid(error);
  // at の手前までを読み終えた範囲として返す
  function complete(): Reading$ {
    // 範囲が短くて何も読めないときに、同じ所を読み続けないようにする
    if (at === 0) return fail(BlockError$Truncated());
    const next = Progress$Progress(base + at, width, height, frameCount, isInImage);
    const list = frames.reduceRight((tail, frame) => List$NonEmpty(frame, tail), List$Empty<Frame$>());
    return Reading$Section(next, list);
  }

  // start から expected のとおりに並んでいなければ、その理由を返す
  function findMismatch(start: number, expected: Uint8Array): BlockError$ | undefined {
    for (const [i, byte] of expected.entries()) {
      if (start + i >= length) return BlockError$Truncated();
      if (bytes[start + i] !== byte) return BlockError$UnexpectedByte(base + start + i);
    }
    return undefined;
  }

  if (base === 0) {
    if (findMismatch(0, SIGNATURE)) return fail(BlockError$NotGif());
    if (length < 13) return fail(BlockError$Truncated());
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
        return base + at < fileSize ? complete() : fail(BlockError$Truncated());
      }
      if (last === undefined) return fail(BlockError$Truncated());
      const dataEnd = last > 0 ? at + 1 + last : at;
      const end = findMismatch(dataEnd, BLOCK_TERMINATOR);
      if (end) return fail(end);
      at = dataEnd + 1;
      isInImage = false;
    }
    if (!isLast && at + MAX_FRAME_HEAD > length) return complete();
    if (bytes[at] === TRAILER) {
      if (base + at + 1 < fileSize) return fail(BlockError$TrailingData());
      at++;
      return complete();
    }
    if (at >= length) return fail(BlockError$Truncated());
    if (frameCount === maxFrames) return fail(BlockError$TooManyFrames());

    const control =
      findMismatch(at, GRAPHIC_CONTROL) ??
      findMismatch(at + 7, BLOCK_TERMINATOR) ??
      findMismatch(at + 8, IMAGE_DESCRIPTOR);
    if (control) return fail(control);
    at += 9;

    if (at + 9 > length) return fail(BlockError$Truncated());
    const [x, y] = [view.getUint16(at, true), view.getUint16(at + 2, true)];
    frames.push(Frame$Frame(x, y, view.getUint16(at + 4, true), view.getUint16(at + 6, true)));
    frameCount++;
    // 9 バイト目がフラグ。最上位ビットがカラーテーブルの有無、下位 3 ビットに 1 を足した数が色の番号のビット数。
    // エディタは、2 ビット以上のカラーテーブルをコマごとに書き、LZW の最小符号サイズを同じビット数にする
    const flags = view.getUint8(at + 8);
    const colorBits = (flags & 7) + 1;
    if (!(flags & 0x80) || colorBits < 2) return fail(BlockError$UnexpectedByte(base + at + 8));
    at += 9 + colorTableLength(flags);
    const codeSize = findMismatch(at, Uint8Array.of(colorBits));
    if (codeSize) return fail(codeSize);
    at++;
    if (bytes[at] === 0) return fail(BlockError$UnexpectedByte(base + at));
    isInImage = true;
  }
}
