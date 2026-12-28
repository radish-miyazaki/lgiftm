// GIF を読む。read でコマの一覧を作り、compose で 1 コマずつ画素に展開する。

// 画面に描いた後、次のコマを描く前にすること
type Disposal = "keep" | "clear" | "restore";

export type Frame = {
  x: number;
  y: number;
  width: number;
  height: number;
  // ファイルに書かれた値のまま（1/100 秒）
  delay: number;
  disposal: Disposal;
  transparent: number | undefined;
  isInterlaced: boolean;
  // RGB の 3 バイトずつ
  colors: Uint8Array;
  minCodeSize: number;
  // 画像データの、最初のサブブロックの位置
  dataOffset: number;
};

export type Gif = { bytes: Uint8Array; width: number; height: number; frames: Frame[] };

export type GifError =
  | { kind: "not-gif" }
  // ブロックの途中で終わっている
  | { kind: "truncated" }
  // offset は、読めなかった所の位置
  | { kind: "broken"; offset: number }
  | { kind: "no-frames" }
  | { kind: "too-many-pixels"; width: number; height: number }
  | { kind: "too-many-frames" };

export type Limits = { pixels: number; frames: number };

const HEADER_LENGTH = 13;
const EXTENSION = 0x21;
const GRAPHIC_CONTROL = 0xf9;
const IMAGE = 0x2c;
const TRAILER = 0x3b;
const MAX_CODE_SIZE = 12;

// 4 は仕様にないが、ブラウザは 3 と同じに扱う
const DISPOSALS: readonly Disposal[] = ["keep", "keep", "clear", "restore", "restore"];

const colorTableLength = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);

type Control = Pick<Frame, "delay" | "disposal" | "transparent">;
const NO_CONTROL: Control = { delay: 0, disposal: "keep", transparent: undefined };

// 画素は展開せず、ブロックの並びだけを読む。
// 終端のない GIF はブラウザが表示するので、ブロックの切れ目で終わっていれば受け取る
export function read(bytes: Uint8Array, limits: Limits): { gif: Gif } | { error: GifError } {
  const { length } = bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  if (signature !== "GIF87a" && signature !== "GIF89a") return { error: { kind: "not-gif" } };
  if (length < HEADER_LENGTH) return { error: { kind: "truncated" } };

  const width = view.getUint16(6, true);
  const height = view.getUint16(8, true);
  if (width === 0 || height === 0) return { error: { kind: "broken", offset: 6 } };
  if (width * height > limits.pixels) return { error: { kind: "too-many-pixels", width, height } };

  let offset = HEADER_LENGTH + colorTableLength(view.getUint8(10));
  const globalColors = bytes.subarray(HEADER_LENGTH, offset);

  // サブブロックの並びの後ろの位置。途中で切れていれば undefined
  function skipSubBlocks(start: number): number | undefined {
    let at = start;
    for (;;) {
      const size = bytes[at];
      if (size === undefined) return undefined;
      at += 1 + size;
      if (size === 0) return at;
    }
  }

  const frames: Frame[] = [];
  let control = NO_CONTROL;
  while (offset < length && bytes[offset] !== TRAILER) {
    const start = offset;
    if (bytes[start] === EXTENSION) {
      const end = skipSubBlocks(start + 2);
      if (end === undefined) return { error: { kind: "truncated" } };
      // コメントやくり返しの回数など、ほかの拡張は使わない
      if (bytes[start + 1] === GRAPHIC_CONTROL) {
        if (bytes[start + 2] !== 4) return { error: { kind: "broken", offset: start } };
        const flags = view.getUint8(start + 3);
        control = {
          delay: view.getUint16(start + 4, true),
          disposal: DISPOSALS[(flags >> 2) & 7] ?? "keep",
          transparent: flags & 1 ? view.getUint8(start + 6) : undefined,
        };
      }
      offset = end;
      continue;
    }
    if (bytes[start] !== IMAGE) {
      // コマの後ろに余計なバイトがあれば、ブラウザと同じく、そこで終わりとみなす
      if (frames.length > 0) break;
      return { error: { kind: "broken", offset: start } };
    }
    if (frames.length === limits.frames) return { error: { kind: "too-many-frames" } };
    if (start + 10 > length) return { error: { kind: "truncated" } };

    const area = {
      x: view.getUint16(start + 1, true),
      y: view.getUint16(start + 3, true),
      width: view.getUint16(start + 5, true),
      height: view.getUint16(start + 7, true),
    };
    const flags = view.getUint8(start + 9);
    const colorsEnd = start + 10 + colorTableLength(flags);
    const minCodeSize = bytes[colorsEnd];
    const end = skipSubBlocks(colorsEnd + 1);
    if (minCodeSize === undefined || end === undefined) return { error: { kind: "truncated" } };

    const localColors = bytes.subarray(start + 10, colorsEnd);
    const colors = localColors.length > 0 ? localColors : globalColors;
    // 画面からはみ出すコマを断ると、1 コマの画素も limits.pixels を超えない
    const isInside =
      area.width > 0 && area.height > 0 && area.x + area.width <= width && area.y + area.height <= height;
    if (!isInside || colors.length === 0 || minCodeSize < 1 || minCodeSize > 8)
      return { error: { kind: "broken", offset: start } };

    frames.push({
      ...area,
      ...control,
      isInterlaced: (flags & 0x40) !== 0,
      colors,
      minCodeSize,
      dataOffset: colorsEnd + 1,
    });
    control = NO_CONTROL;
    offset = end;
  }
  // 色の表の途中で終わると、offset が length を超える
  if (offset > length) return { error: { kind: "truncated" } };
  return frames.length === 0 ? { error: { kind: "no-frames" } } : { gif: { bytes, width, height, frames } };
}

// LZW を展開し、色の番号を output に書いて、書いた数を返す。データが足りないか壊れていれば、そこまでで終える
function decodePixels(bytes: Uint8Array, { dataOffset, minCodeSize }: Frame, output: Uint8Array): number {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  // 辞書の列は、どれも output に書いた部分と同じ並びなので、位置と長さだけを持つ
  const starts = new Uint32Array(1 << MAX_CODE_SIZE);
  const lengths = new Uint32Array(1 << MAX_CODE_SIZE);
  let next = end + 1;
  let codeSize = minCodeSize + 1;
  let previousStart = 0;
  let previousLength = 0;

  let at = dataOffset;
  let blockEnd = at;
  let bits = 0;
  let bitCount = 0;
  let written = 0;
  while (written < output.length) {
    while (bitCount < codeSize) {
      if (at === blockEnd) {
        const size = bytes[at++];
        if (!size) return written;
        blockEnd = at + size;
      }
      bits |= bytes[at++]! << bitCount;
      bitCount += 8;
    }
    const code = bits & ((1 << codeSize) - 1);
    bits >>>= codeSize;
    bitCount -= codeSize;

    if (code === end) return written;
    if (code === clear) {
      next = end + 1;
      codeSize = minCodeSize + 1;
      previousLength = 0;
      continue;
    }
    // 前の列といまの列は output の中で隣り合っているので、前の列を 1 画素伸ばすと、新しい列になる
    if (previousLength > 0 && next < starts.length) {
      starts[next] = previousStart;
      lengths[next] = previousLength + 1;
      next++;
    }
    // 2 色の画像では、最初の符号を読むと、列を足していなくても、符号が 1 ビット長くなる
    if (next === 1 << codeSize && codeSize < MAX_CODE_SIZE) codeSize++;
    if (code >= next) return written;

    previousStart = written;
    if (code < clear) {
      output[written++] = code;
      previousLength = 1;
      continue;
    }
    previousLength = lengths[code]!;
    let from = starts[code]!;
    const to = Math.min(written + previousLength, output.length);
    // 書いたばかりの画素を読むことがあるので、1 つずつ写す
    while (written < to) output[written++] = output[from++]!;
  }
  return written;
}

// データに並んでいる順に、画像の中の行の番号を返す
function* rowsOf({ height, isInterlaced }: Frame): Generator<number> {
  const passes = isInterlaced
    ? [[0, 8] as const, [4, 8] as const, [2, 4] as const, [1, 2] as const]
    : [[0, 1] as const];
  for (const [first, step] of passes) for (let row = first; row < height; row += step) yield row;
}

// 色の番号から、RGBA を 1 つの数にした値を引く表。色の表にない番号は黒にする
function createPalette(colors: Uint8Array): Uint32Array {
  const rgba = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++)
    rgba.set([colors[i * 3] ?? 0, colors[i * 3 + 1] ?? 0, colors[i * 3 + 2] ?? 0, 255], i * 4);
  return new Uint32Array(rgba.buffer);
}

// 先頭から 1 コマずつ、画面の全体を RGBA で返す。
// どのコマでも同じ配列を書き換えて返すので、使う側は、次に進む前に使い終えるか、写しを取る
export function* compose({ bytes, width, height, frames }: Gif): Generator<Uint8ClampedArray<ArrayBuffer>> {
  const pixels = new Uint32Array(width * height);
  const screen = new Uint8ClampedArray(pixels.buffer);
  const indexes = new Uint8Array(pixels.length);
  let before: Uint32Array | undefined;

  for (const frame of frames) {
    if (frame.disposal === "restore") {
      before ??= new Uint32Array(pixels.length);
      before.set(pixels);
    }
    const written = decodePixels(bytes, frame, indexes.subarray(0, frame.width * frame.height));
    const palette = createPalette(frame.colors);
    let from = 0;
    for (const row of rowsOf(frame)) {
      let to = (frame.y + row) * width + frame.x;
      const rowEnd = Math.min(from + frame.width, written);
      for (; from < rowEnd; from++, to++) {
        const index = indexes[from]!;
        if (index !== frame.transparent) pixels[to] = palette[index]!;
      }
    }
    yield screen;

    if (frame.disposal === "restore" && before) pixels.set(before);
    if (frame.disposal !== "clear") continue;
    for (let row = frame.y; row < frame.y + frame.height; row++) {
      const start = row * width + frame.x;
      pixels.fill(0, start, start + frame.width);
    }
  }
}
