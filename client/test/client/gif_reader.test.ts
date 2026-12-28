import assert from "node:assert/strict";
import { test } from "node:test";
import { compose, type Gif, type Limits, read } from "../../src/client/gif/gif_reader.ts";

const LIMITS: Limits = { pixels: 4_000_000, frames: 1_000 };
const u16 = (value: number) => [value & 255, value >> 8];
const ascii = (text: string) => [...new TextEncoder().encode(text)];

// 0 は赤、1 は緑、2 は青、3 は白
const COLORS = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255];
const LETTERS = ["R", "G", "B", "W"];
const TRAILER = [0x3b];

const screen = (width: number, height: number, colors: number[] = COLORS) => [
  ...ascii("GIF89a"),
  ...u16(width),
  ...u16(height),
  colors.length > 0 ? 0x80 | (Math.log2(colors.length / 3) - 1) : 0,
  0,
  0,
  ...colors,
];

const control = ({ delay = 0, disposal = 0, transparent = -1 }) => [
  0x21,
  0xf9,
  4,
  (disposal << 2) | (transparent >= 0 ? 1 : 0),
  ...u16(delay),
  Math.max(transparent, 0),
  0,
];

const subBlocks = (data: number[], size = 255) => {
  const blocks: number[] = [];
  for (let i = 0; i < data.length; i += size) blocks.push(Math.min(size, data.length - i), ...data.slice(i, i + size));
  return [...blocks, 0];
};

// codes は、符号と、その長さ（ビット）の組
function pack(codes: [number, number][]): number[] {
  const bytes: number[] = [];
  let bits = 0;
  let count = 0;
  for (const [code, size] of codes) {
    bits |= code << count;
    count += size;
    for (; count >= 8; count -= 8, bits >>>= 8) bytes.push(bits & 255);
  }
  return count > 0 ? [...bytes, bits & 255] : bytes;
}

// 辞書がいっぱいになっても、消さずに使い続ける
function compress(pixels: number[], minCodeSize: number): number[] {
  const clear = 1 << minCodeSize;
  const codes: [number, number][] = [[clear, minCodeSize + 1]];
  const table = new Map<string, number>(Array.from({ length: clear }, (_, i) => [String(i), i]));
  let size = minCodeSize + 1;
  let next = clear + 2;
  let text = "";
  for (const pixel of pixels) {
    const longer = text ? `${text},${pixel}` : String(pixel);
    if (table.has(longer)) {
      text = longer;
      continue;
    }
    codes.push([table.get(text)!, size]);
    if (next < 4096) {
      if (next === 1 << size) size++;
      table.set(longer, next++);
    }
    text = String(pixel);
  }
  codes.push([table.get(text)!, size]);
  if (next === 1 << size && size < 12) size++;
  codes.push([clear + 1, size]);
  return pack(codes);
}

type Area = { x?: number; y?: number; width: number; height: number };
const image = ({ x = 0, y = 0, width, height }: Area, data: number[], flags = 0, colors: number[] = []) => [
  0x2c,
  ...[x, y, width, height].flatMap(u16),
  flags,
  ...colors,
  ...data,
];
const picture = (area: Area, pixels: number[], flags = 0) => image(area, [2, ...subBlocks(compress(pixels, 2))], flags);

function open(...parts: number[][]): Gif {
  const result = read(Uint8Array.from(parts.flat()), LIMITS);
  if ("error" in result) assert.fail(JSON.stringify(result.error));
  return result.gif;
}

const errorOf = (bytes: number[], limits = LIMITS) => {
  const result = read(Uint8Array.from(bytes), limits);
  return "error" in result ? result.error : undefined;
};

// 透明な画素は . にする
function draw(gif: Gif): string[] {
  const name = (rgba: number[]) => {
    if (rgba[3] === 0) return ".";
    const index = LETTERS.findIndex((_, i) => COLORS.slice(i * 3, i * 3 + 3).every((value, j) => value === rgba[j]));
    return LETTERS[index] ?? "?";
  };
  return Array.from(compose(gif), (pixels) => {
    const names = Array.from({ length: pixels.length / 4 }, (_, i) => name([...pixels.subarray(i * 4, i * 4 + 4)]));
    return Array.from({ length: gif.height }, (_, row) =>
      names.slice(row * gif.width, (row + 1) * gif.width).join(""),
    ).join("/");
  });
}

test("ほかのツールで作られた GIF を、同じ画素に展開する", () => {
  // 広く知られている 10×10 の見本。白、赤、青、黒の 4 色
  const hex =
    "4749463839610a000a00910000ffffffff00000000ff00000021f90400000000002c000000000a000a00000216" +
    "8c2d99872a1cdc33a00275ec95faa8de608c04914c01003b";
  const bytes = Uint8Array.from(Buffer.from(hex, "hex"));
  const result = read(bytes, LIMITS);
  assert.ok("gif" in result);
  const [pixels] = compose(result.gif);
  const rows = Array.from({ length: 10 }, (_, row) =>
    Array.from({ length: 10 }, (_, column) => {
      const at = (row * 10 + column) * 4;
      return { "255,255,255": "0", "255,0,0": "1", "0,0,255": "2" }[String([...pixels!.subarray(at, at + 3)])];
    }).join(""),
  );
  const [top, upper, lower, bottom] = ["1111122222", "1110000222", "2220000111", "2222211111"];
  assert.deepEqual(rows, [top, top, top, upper, upper, lower, lower, bottom, bottom, bottom]);
});

test("コマの位置、時間、消し方、透明色を読む", () => {
  const gif = open(
    screen(3, 2),
    [0x21, 0xff, 11, ...ascii("NETSCAPE2.0"), 3, 1, 0, 0, 0],
    [0x21, 0xfe, 2, 7, 7, 0],
    control({ delay: 300, disposal: 2, transparent: 3 }),
    picture({ x: 1, y: 1, width: 2, height: 1 }, [0, 1]),
    // 前のコマの指定は、次のコマには効かない
    picture({ width: 1, height: 1 }, [0]),
    TRAILER,
  );
  assert.deepEqual([gif.width, gif.height, gif.frames.length], [3, 2, 2]);
  const summary = gif.frames.map(({ x, y, width, height, delay, disposal, transparent }) => ({
    area: [x, y, width, height],
    delay,
    disposal,
    transparent,
  }));
  assert.deepEqual(summary, [
    { area: [1, 1, 2, 1], delay: 300, disposal: "clear", transparent: 3 },
    { area: [0, 0, 1, 1], delay: 0, disposal: "keep", transparent: undefined },
  ]);
});

test("制御とコマの間にコメントがあっても、制御が効く", () => {
  const comment = [0x21, 0xfe, 1, 7, 0];
  const gif = open(screen(1, 1), control({ delay: 5 }), comment, picture({ width: 1, height: 1 }, [0]), TRAILER);
  assert.equal(gif.frames[0]?.delay, 5);
});

test("消し方に合わせて、コマを重ねる", () => {
  const second = (disposal: number) =>
    draw(
      open(
        screen(3, 1),
        picture({ width: 3, height: 1 }, [0, 0, 0]),
        control({ disposal }),
        picture({ x: 1, width: 2, height: 1 }, [1, 1]),
        picture({ x: 2, width: 1, height: 1 }, [2]),
        TRAILER,
      ),
    );
  const keep = ["RRR", "RGG", "RGB"];
  const clear = ["RRR", "RGG", "R.B"];
  const restore = ["RRR", "RGG", "RRB"];
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(second), [keep, keep, clear, restore, restore, keep, keep, keep]);
});

test("消すのは、そのコマの範囲だけ", () => {
  const gif = open(
    screen(3, 3),
    picture({ width: 3, height: 3 }, [0, 0, 0, 0, 0, 0, 0, 0, 0]),
    control({ disposal: 2 }),
    picture({ x: 1, width: 1, height: 2 }, [1, 1]),
    picture({ width: 1, height: 1 }, [3]),
    TRAILER,
  );
  assert.deepEqual(draw(gif), ["RRR/RRR/RRR", "RGR/RGR/RRR", "W.R/R.R/RRR"]);
});

test("コマを、書かれた位置に描く", () => {
  const gif = open(screen(3, 3), picture({ x: 1, y: 2, width: 2, height: 1 }, [1, 2]), TRAILER);
  assert.deepEqual(draw(gif), [".../.../.GB"]);
});

test("最初のコマを戻すと、何も描いていない画面になる", () => {
  const gif = open(
    screen(2, 1),
    control({ disposal: 3 }),
    picture({ width: 1, height: 1 }, [0]),
    picture({ x: 1, width: 1, height: 1 }, [1]),
    TRAILER,
  );
  assert.deepEqual(draw(gif), ["R.", ".G"]);
});

test("戻すコマが続いても、初めの画面に戻す", () => {
  const gif = open(
    screen(3, 1),
    picture({ width: 3, height: 1 }, [0, 0, 0]),
    ...[1, 2].flatMap((color) => [control({ disposal: 3 }), picture({ x: color, width: 1, height: 1 }, [color])]),
    picture({ width: 1, height: 1 }, [3]),
    TRAILER,
  );
  assert.deepEqual(draw(gif), ["RRR", "RGR", "RRB", "WRR"]);
});

test("透明な画素は、下の画面を残す", () => {
  const gif = open(
    screen(2, 1),
    control({ transparent: 0 }),
    picture({ width: 2, height: 1 }, [0, 1]),
    control({ transparent: 1 }),
    picture({ width: 2, height: 1 }, [2, 1]),
    TRAILER,
  );
  assert.deepEqual(draw(gif), [".G", "BG"]);
});

test("飛び飛びに並んだ行を、元の順に戻す", () => {
  const stored = [0, 8, 4, 2, 6, 1, 3, 5, 7];
  // 行ごとに違う色にする
  const colors = Array.from({ length: 16 }, (_, i) => [i, 0, 0]).flat();
  const data = [4, ...subBlocks(compress(stored, 4))];
  const [pixels] = compose(open(screen(1, 9, colors), image({ width: 1, height: 9 }, data, 0x40), TRAILER));
  assert.deepEqual(
    Array.from(stored, (_, row) => pixels![row * 4]),
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
  );
});

test("コマごとの色の表があれば、そちらを使う", () => {
  const data = [2, ...subBlocks(compress([0, 1], 2))];
  const swapped = [0, 0, 255, 255, 0, 0];
  const area = { width: 2, height: 1 };
  assert.deepEqual(draw(open(screen(2, 1), image(area, data, 0x80, swapped), image(area, data), TRAILER)), [
    "BR",
    "RG",
  ]);
});

test("色の表にない番号は、黒にする", () => {
  const colors = COLORS.slice(0, 6);
  const [pixels] = compose(open(screen(2, 1, colors), picture({ width: 2, height: 1 }, [1, 3]), TRAILER));
  assert.deepEqual([...pixels!], [0, 255, 0, 255, 0, 0, 0, 255]);
});

// 種を固定した乱数。同じ色が続きやすくする
function randomPixels(count: number, colors: number, seed: number): number[] {
  let state = seed;
  const random = () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0) / 2 ** 32;
  let last = 0;
  return Array.from({ length: count }, () => (random() < 0.4 ? last : (last = Math.floor(random() * colors))));
}

test("辞書が大きくなっても、いっぱいになった後も、画素を取り違えない", () => {
  for (let minCodeSize = 1; minCodeSize <= 8; minCodeSize++) {
    const count = 1 << minCodeSize;
    const colors = Array.from({ length: count }, (_, i) => [i, 0, 255 - i]).flat();
    const [width, height] = [199, 151];
    const pixels = randomPixels(width * height, count, minCodeSize);
    for (const size of [1, 254, 255]) {
      const data = [minCodeSize, ...subBlocks(compress(pixels, minCodeSize), size)];
      const [rgba] = compose(open(screen(width, height, colors), image({ width, height }, data), TRAILER));
      const actual = pixels.map((_, i) => rgba![i * 4]);
      assert.deepEqual(actual, pixels, `${minCodeSize} ビット、${size} バイトずつ`);
    }
  }
});

// 4 色の画像の、長さが 3 ビットのままの符号。4 は辞書を消す、5 は終わり
const threeBits = (...codes: number[]) => codes.map((code): [number, number] => [code, 3]);
const drawCodes = (width: number, codes: [number, number][]) =>
  draw(open(screen(width, 1), image({ width, height: 1 }, [2, ...subBlocks(pack(codes))]), TRAILER));

test("途中で辞書を消しても、続きを読む", () => {
  assert.deepEqual(drawCodes(7, threeBits(4, 0, 6, 4, 1, 1, 6)), ["RRRGGGG"]);
  // 符号が 4 ビットに伸びた後で消すと、3 ビットに戻る
  const longer: [number, number][] = [...threeBits(4, 0, 1, 0), [4, 4], ...threeBits(2, 3)];
  assert.deepEqual(drawCodes(5, longer), ["RGRBW"]);
});

test("画素のデータが足りないか壊れていれば、読めたところまで描く", () => {
  assert.deepEqual(drawCodes(4, threeBits(4, 0, 1, 5)), ["RG.."]);
  // 最後の符号で、バイトの切れ目にちょうど合う
  assert.deepEqual(drawCodes(6, [...threeBits(4, 0, 1, 0), [1, 4]]), ["RGRG.."]);
  // 続くブロックを、画素のデータとして読まない
  const short = image({ width: 6, height: 1 }, [2, ...subBlocks(pack([...threeBits(4, 0, 1, 0), [1, 4]]))]);
  const next = picture({ width: 1, height: 1 }, [2]);
  assert.deepEqual(draw(open(screen(6, 1), short, control({}), next, TRAILER)), ["RGRG..", "BGRG.."]);
  // まだ辞書にない符号
  assert.deepEqual(drawCodes(4, threeBits(4, 0, 7, 0, 0)), ["R..."]);
  assert.deepEqual(drawCodes(1, threeBits(4, 6)), ["."]);
});

test("画素のデータが余っていれば、残りを使わない", () => {
  const gif = open(screen(2, 1), picture({ width: 2, height: 1 }, [1, 2, 2, 2, 2, 2, 2, 2]), TRAILER);
  assert.deepEqual(draw(gif), ["GB"]);
});

test("読めないファイルは、理由を返す", () => {
  const frame = picture({ width: 2, height: 2 }, [0, 1, 2, 3]);
  const start = 25;
  const cases: [string, number[], unknown][] = [
    ["空", [], { kind: "not-gif" }],
    ["HTML", ascii("<!doctype html>"), { kind: "not-gif" }],
    ["PNG", [0x89, ...ascii("PNG\r\n\x1a\n"), 0, 0, 0, 13], { kind: "not-gif" }],
    ["別の版", [...ascii("GIF88a"), ...screen(2, 2).slice(6), ...frame, ...TRAILER], { kind: "not-gif" }],
    ["幅が 0", [...screen(0, 2), ...frame, ...TRAILER], { kind: "broken", offset: 6 }],
    ["高さが 0", [...screen(2, 0), ...frame, ...TRAILER], { kind: "broken", offset: 6 }],
    ["コマがない", [...screen(2, 2), ...TRAILER], { kind: "no-frames" }],
    ["知らないブロック", [...screen(2, 2), 0x40, ...frame], { kind: "broken", offset: start }],
    ["長さの違う制御", [...screen(2, 2), 0x21, 0xf9, 3, 0, 0, 0, 0, ...frame], { kind: "broken", offset: start }],
    ["色の表がない", [...screen(2, 2, []), ...frame, ...TRAILER], { kind: "broken", offset: 13 }],
    [
      "右にはみ出す",
      [...screen(2, 2), ...picture({ x: 1, width: 2, height: 2 }, [0])],
      { kind: "broken", offset: start },
    ],
    [
      "下にはみ出す",
      [...screen(2, 2), ...picture({ y: 1, width: 2, height: 2 }, [0])],
      { kind: "broken", offset: start },
    ],
    ["幅が 0 のコマ", [...screen(2, 2), ...picture({ width: 0, height: 2 }, [0])], { kind: "broken", offset: start }],
    ["高さが 0 のコマ", [...screen(2, 2), ...picture({ width: 2, height: 0 }, [0])], { kind: "broken", offset: start }],
    ["符号が短すぎる", [...screen(2, 2), ...image({ width: 2, height: 2 }, [0, 0])], { kind: "broken", offset: start }],
    ["符号が長すぎる", [...screen(2, 2), ...image({ width: 2, height: 2 }, [9, 0])], { kind: "broken", offset: start }],
  ];
  for (const [name, bytes, expected] of cases) assert.deepEqual(errorOf(bytes), expected, name);
});

test("GIF87a も読む", () => {
  const bytes = [...ascii("GIF87a"), ...screen(1, 1).slice(6), ...picture({ width: 1, height: 1 }, [1]), ...TRAILER];
  assert.deepEqual(draw(open(bytes)), ["G"]);
});

test("上限ちょうどは受け取り、超えたら断る", () => {
  const frame = picture({ width: 1, height: 1 }, [0]);
  const bytes = [...screen(3, 2), ...frame, ...frame, ...TRAILER];
  assert.equal(errorOf(bytes, { pixels: 6, frames: 2 }), undefined);
  assert.deepEqual(errorOf(bytes, { pixels: 5, frames: 2 }), { kind: "too-many-pixels", width: 3, height: 2 });
  assert.deepEqual(errorOf(bytes, { pixels: 6, frames: 1 }), { kind: "too-many-frames" });
  // 小さいファイルに、大きな画面を書いたもの
  assert.deepEqual(errorOf(screen(65_535, 65_535)), { kind: "too-many-pixels", width: 65_535, height: 65_535 });
});

test("途中で切れたファイルは断り、ブロックの切れ目で終わったものは受け取る", () => {
  const blocks = [
    screen(2, 2),
    control({ delay: 5 }),
    picture({ width: 2, height: 2 }, [0, 1, 2, 3]),
    control({ delay: 5 }),
    picture({ width: 2, height: 2 }, [3, 2, 1, 0]),
  ];
  const ends = blocks.map((_, i) => blocks.slice(0, i + 1).flat().length);
  const bytes = [...blocks.flat(), ...TRAILER];
  for (let length = 6; length <= bytes.length; length++) {
    const error = errorOf(bytes.slice(0, length));
    const isEnd = ends.includes(length) || length === bytes.length;
    const expected = !isEnd ? { kind: "truncated" } : length <= ends[1]! ? { kind: "no-frames" } : undefined;
    assert.deepEqual(error, expected, `${length} バイト`);
  }
});

test("終端の後ろにあるものは読まない", () => {
  const frame = picture({ width: 1, height: 1 }, [0]);
  assert.equal(open(screen(1, 1), frame, TRAILER, frame, [1, 2, 3]).frames.length, 1);
});

test("コマの後ろに余計なバイトがあれば、そこで終わりとみなす", () => {
  const frame = picture({ width: 1, height: 1 }, [0]);
  assert.equal(open(screen(1, 1), frame, frame, [0], frame, TRAILER).frames.length, 2);
});

test("大きなバッファの途中にある GIF を読む", () => {
  const bytes = [...screen(2, 1), ...picture({ width: 2, height: 1 }, [2, 3]), ...TRAILER];
  const buffer = Uint8Array.from([9, 9, 9, ...bytes, 9]);
  const result = read(buffer.subarray(3, 3 + bytes.length), LIMITS);
  assert.ok("gif" in result);
  assert.deepEqual(draw(result.gif), ["BW"]);
});
