// GIF を 1 コマずつ書き出す。
// ブロックの並びとデータの区切り方は、サーバーの検査（server/src/server/platform/gif_blocks.ts）が受け取る形に合わせる。
import { chooseColors } from "./color_table.ts";

// colors は、透明の 1 色を含む色の数
export type Options = { width: number; height: number; colors: 64 | 128 | 256 };

// pixels は、画面の全体の RGBA。A は見ない。delay は 1/100 秒
export type Picture = { pixels: Uint8ClampedArray; delay: number };

const encode = (text: string) => new TextEncoder().encode(text);
const u16 = (value: number) => [value & 255, value >> 8];

const LOOP_FOREVER = [0x21, 0xff, 11, ...encode("NETSCAPE2.0"), 3, 1, 0, 0, 0];
const TRAILER = 0x3b;
const TRANSPARENT = 0;
const MAX_CODES = 4096;
const MAX_SUB_BLOCK = 255;

// 前のコマとの色の差（RGB の差の 2 乗の合計）がこの値までなら、描き直さない
const TOLERANCE = 48;
// 色の差がこの値までの色には、圧縮のときに代えてよい
const REPLACEABLE = 150;

type Area = { x: number; y: number; width: number; height: number };
type Bytes = Uint8ClampedArray | Uint8Array;

// pictures は 1 つずつ取り出し、次を取り出す前に使い終える。返した順につなげると、1 つの GIF になる
export function* write(
  { width, height, colors }: Options,
  pictures: Iterable<Picture>,
): Generator<Uint8Array<ArrayBuffer>> {
  yield Uint8Array.of(...encode("GIF89a"), ...u16(width), ...u16(height), 0, 0, 0, ...LOOP_FOREVER);

  // 画素ごとの、最後に描いたときの元の色と、減色して実際に描いた色。まだ描いていない画素は A が 0
  const drawn = {
    original: new Uint8ClampedArray(width * height * 4),
    reduced: new Uint8ClampedArray(width * height * 4),
  };
  const indexes = new Uint8Array(width * height);
  for (const { pixels, delay } of pictures) {
    const area = findChanges(drawn, pixels, indexes, width);
    const table = chooseColors(pixels, indexes, colors - 1);
    // indexes の一部を近い色に代えるので、描いた色は、書き出した後の indexes から求める
    const frame = encodeFrame(indexes, area, width, table, delay);
    for (let i = 0; i < indexes.length; i++) {
      const index = indexes[i]!;
      if (index === TRANSPARENT) continue;
      copyColor(drawn.original, i * 4, pixels, i * 4);
      copyColor(drawn.reduced, i * 4, table, (index - 1) * 3);
    }
    yield frame;
  }
  yield Uint8Array.of(TRAILER);
}

function copyColor(to: Uint8ClampedArray, at: number, from: Bytes, start: number) {
  to[at] = from[start]!;
  to[at + 1] = from[start + 1]!;
  to[at + 2] = from[start + 2]!;
  to[at + 3] = 255;
}

function difference(a: Bytes, aStart: number, b: Bytes, bStart: number): number {
  const red = a[aStart]! - b[bStart]!;
  const green = a[aStart + 1]! - b[bStart + 1]!;
  const blue = a[aStart + 2]! - b[bStart + 2]!;
  return red * red + green * green + blue * blue;
}

const isSimilar = (drawn: Uint8ClampedArray, pixels: Uint8ClampedArray, at: number) =>
  drawn[at + 3] !== 0 && difference(drawn, at, pixels, at) <= TOLERANCE;

// 描き直す画素の indexes を 1 に、ほかを透明にして、描き直す範囲を返す。
// 元の色が動いていなければ、減色で差が残っていても描き直さない。
// 減色した色に近ければ、雑音で元の色が揺れても描き直さない
function findChanges(
  drawn: { original: Uint8ClampedArray; reduced: Uint8ClampedArray },
  pixels: Uint8ClampedArray,
  indexes: Uint8Array,
  width: number,
): Area {
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
  for (let i = 0; i < indexes.length; i++) {
    if (isSimilar(drawn.original, pixels, i * 4) || isSimilar(drawn.reduced, pixels, i * 4)) {
      indexes[i] = TRANSPARENT;
      continue;
    }
    indexes[i] = 1;
    const x = i % width;
    const y = (i - x) / width;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  // 何も変わらなくても、時間を伝えるために、透明な 1 画素のコマを書く
  if (right < 0) return { x: 0, y: 0, width: 1, height: 1 };
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

// indexes の一部を、近い色の番号に書き換える
function encodeFrame(
  indexes: Uint8Array,
  area: Area,
  screenWidth: number,
  table: Uint8Array,
  delay: number,
): Uint8Array<ArrayBuffer> {
  // 透明の分を足した番号を表せるビット数。画素のデータは 2 ビット以上と決まっている
  const bits = Math.max(2, 32 - Math.clz32(table.length / 3));
  const head = [0x21, 0xf9, 4, (1 << 2) | 1, ...u16(delay), TRANSPARENT, 0];
  head.push(0x2c, ...[area.x, area.y, area.width, area.height].flatMap(u16), 0x80 | (bits - 1));

  const data = compress(indexes, area, screenWidth, bits, findReplacements(table));
  const dataStart = head.length + (3 << bits) + 1;
  const bytes = new Uint8Array(dataStart + data.length + Math.ceil(data.length / MAX_SUB_BLOCK) + 1);
  bytes.set(head);
  bytes.set(table, head.length + 3);
  bytes[dataStart - 1] = bits;
  let at = dataStart;
  for (let i = 0; i < data.length; i += MAX_SUB_BLOCK) {
    const block = data.subarray(i, i + MAX_SUB_BLOCK);
    bytes[at] = block.length;
    bytes.set(block, at + 1);
    at += 1 + block.length;
  }
  return bytes;
}

// 番号ごとに、代えてよい色の番号を、近い順に並べる。透明は、ほかの色に代えず、ほかの色からも代えない
function findReplacements(table: Uint8Array): number[][] {
  const starts = Array.from({ length: table.length / 3 }, (_, i) => i * 3);
  const replacements = starts.map((start) => {
    const distance = (other: number) => difference(table, start, table, other);
    return starts
      .filter((other) => other !== start && distance(other) <= REPLACEABLE)
      .sort((a, b) => distance(a) - distance(b))
      .map((other) => other / 3 + 1);
  });
  return [[], ...replacements];
}

// indexes のうち area の範囲を、LZW で圧縮する。
// 同じ列が続くほど小さくなるので、辞書にある列が続かなくなったら、近い色に代えて続くかを見る。代えた番号は indexes に書き込む
function compress(
  indexes: Uint8Array,
  area: Area,
  screenWidth: number,
  minCodeSize: number,
  replacements: number[][],
): Uint8Array {
  const clear = 1 << minCodeSize;
  // 符号は 12 ビット以下で、1 画素につき 1 つまでなので、1 画素に 2 バイトあれば、途中で辞書を消す符号も入る。
  // 足した分は、最初と最後の符号に使う
  const output = new Uint8Array(area.width * area.height * 2 + 16);
  let length = 0;
  let bits = 0;
  let bitCount = 0;
  let codeSize = minCodeSize + 1;
  const put = (code: number) => {
    bits |= code << bitCount;
    bitCount += codeSize;
    for (; bitCount >= 8; bitCount -= 8, bits >>>= 8) output[length++] = bits & 255;
  };

  // 「列の符号 × 256 + 次の番号」から、1 つ長い列の符号を引く表。0 は、まだない列
  const longer = new Uint16Array(MAX_CODES * 256);
  let next = clear + 2;
  put(clear);

  let code = -1;
  for (let y = area.y; y < area.y + area.height; y++) {
    const rowStart = y * screenWidth + area.x;
    for (let i = rowStart; i < rowStart + area.width; i++) {
      const index = indexes[i]!;
      if (code < 0) {
        code = index;
        continue;
      }
      const key = code * 256 + index;
      if (longer[key] !== 0) {
        code = longer[key]!;
        continue;
      }
      const replacement = replacements[index]!.find((other) => longer[code * 256 + other] !== 0);
      if (replacement !== undefined) {
        indexes[i] = replacement;
        code = longer[code * 256 + replacement]!;
        continue;
      }
      put(code);
      code = index;
      if (next < MAX_CODES) {
        if (next === 1 << codeSize) codeSize++;
        longer[key] = next++;
        continue;
      }
      // 辞書がいっぱいなので、消して作り直す
      put(clear);
      longer.fill(0);
      next = clear + 2;
      codeSize = minCodeSize + 1;
    }
  }
  put(code);
  // 読む側は、最後の符号の後にも列を 1 つ足すので、符号が長くなることがある
  if (next === 1 << codeSize && next < MAX_CODES) codeSize++;
  put(clear + 1);
  if (bitCount > 0) output[length++] = bits & 255;
  return output.subarray(0, length);
}
