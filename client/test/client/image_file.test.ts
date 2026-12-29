import assert from "node:assert/strict";
import { test } from "node:test";
import { type ImageFileLimits, inspect, open } from "./image_file.ts";

const LIMITS: ImageFileLimits = { gif: { pixels: 100, frames: 2 }, stillPixels: 1_000_000, aspectRatio: 10 };

const ascii = (text: string) => [...new TextEncoder().encode(text)];
const u16 = (value: number) => [value >> 8, value & 255];
const u16le = (value: number) => u16(value).reverse();
const u32le = (value: number) => [...u16le(value & 0xffff), ...u16le(value >>> 16)];

const png = (width: number, height: number) => [
  ...[0x89, ...ascii("PNG\r\n\x1a\n")],
  ...[0, 0, 0, 13, ...ascii("IHDR"), 0, 0, ...u16(width), 0, 0, ...u16(height), 8, 6, 0, 0, 0],
];
const jpeg = (width: number, height: number, marker = 0xc0, before: number[] = []) => [
  ...[0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, ...before],
  ...[0xff, marker, 0, 11, 8, ...u16(height), ...u16(width), 1, 1, 0x11, 0],
];
const webp = (chunk: string, data: number[]) => [
  ...[...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")],
  ...[...ascii(chunk), 0, 0, 0, 0, ...data],
];
const gif = (width: number, height: number, frames = 1) => [
  ...[...ascii("GIF89a"), ...u16le(width), ...u16le(height), 0x80, 0, 0, 0, 0, 0, 255, 255, 255],
  ...Array.from({ length: frames }, () => [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]).flat(),
  0x3b,
];

// 大きさと同じ形の中身を持つブロック
const block = (marker: number) => [0xff, marker, 0, 11, 8, ...u16(9), ...u16(9), 1, 1, 0x11, 0];
const longBlock = (marker: number, length: number) => [0xff, marker, ...u16(length), ...Array(length - 2).fill(1)];

const show = (bytes: number[], read = (file: Uint8Array) => inspect(file, LIMITS)) => {
  const image = read(Uint8Array.from(bytes));
  if (image.kind === "failed") return image.reason;
  const { width, height } = image.kind === "gif" ? image.gif : image;
  return `${image.kind} ${width}x${height}`;
};

test("種類と大きさを、中身から読む", () => {
  const cases: [string, number[], string][] = [
    ["GIF", gif(10, 8), "gif 10x8"],
    ["PNG", png(300, 200), "still 300x200"],
    ["JPEG", jpeg(300, 200), "still 300x200"],
    [
      "撮影の情報や色の情報のような、256 バイト以上のブロックがある JPEG",
      jpeg(300, 200, 0xc0, [...longBlock(0xe1, 0x1234), ...longBlock(0xe2, 0xffff), ...longBlock(0xe2, 0x100)]),
      "still 300x200",
    ],
    [
      "SOF と番号の近いブロックがある JPEG",
      jpeg(300, 200, 0xc0, [0xff, 0xc4, 0, 9, 0, 9, 9, 9, 9, 9, 9]),
      "still 300x200",
    ],
    ["ほかの番号のブロックがある JPEG", jpeg(300, 200, 0xc0, [0xff, 0xc8, 0, 2, 0xff, 0xcc, 0, 2]), "still 300x200"],
    ["ブロックの前に 0xff が続く JPEG", jpeg(300, 200, 0xc0, [0xff, 0xff]), "still 300x200"],
    // 上の 2 ビットは大きさではない
    ["WebP", webp("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, ...u16le(300 | 0x4000), ...u16le(200 | 0x8000)]), "still 300x200"],
    ["可逆の WebP", webp("VP8L", [0x2f, ...u32le(299 | (199 << 14) | (1 << 28))]), "still 300x200"],
    ["拡張の WebP", webp("VP8X", [0, 0, 0, 0, ...u16le(299), 0, ...u16le(199), 0]), "still 300x200"],
    ["幅が 16 ビットを超える WebP", webp("VP8X", [0, 0, 0, 0, 0, 0, 1, ...u16le(6999), 0]), "too-many-pixels"],
    ["高さが 16 ビットを超える WebP", webp("VP8X", [0, 0, 0, 0, ...u16le(6999), 0, 0, 0, 1]), "too-many-pixels"],
  ];
  for (const [name, bytes, expected] of cases) assert.equal(show(bytes), expected, name);

  // プログレッシブなど、JPEG の種類ごとに番号が違う
  for (const marker of [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]) {
    assert.equal(show(jpeg(300, 200, marker)), "still 300x200", marker.toString(16));
  }
  for (const marker of [0xbf, 0xc4, 0xc8, 0xcc, 0xd0]) {
    assert.equal(show(jpeg(300, 200, 0xc0, block(marker))), "still 300x200", marker.toString(16));
  }

  // 大きな配列の途中にあるとき
  const part = Uint8Array.from([0, 0, ...png(300, 200)]).subarray(2);
  assert.deepEqual(inspect(part, LIMITS), { kind: "still", width: 300, height: 200 });
});

test("対応していない種類を断る", () => {
  const cases = [
    "",
    "<svg xmlns='http://www.w3.org/2000/svg'/>",
    "<!doctype html>",
    "BM",
    "RIFF\0\0\0\0WAVEfmt ",
    "GIF80a",
    "RIFX\0\0\0\0WEBPVP8X",
  ];
  for (const text of cases) assert.equal(show(ascii(text)), "unsupported", text);
});

test("途中で切れているか、壊れているか、大きさのない画像を断る", () => {
  const cases: [string, number[]][] = [
    ["GIF", gif(10, 8).slice(0, 20)],
    ["コマのない GIF", gif(10, 8, 0)],
    ["幅が 0 の GIF", gif(0, 8)],
    ["知らないブロックの GIF", [...gif(10, 8, 0).slice(0, -1), 1]],
    ["コマが画面からはみ出す GIF", gif(10, 8).with(-15, 10)],
    ["PNG", png(300, 200).slice(0, 22)],
    ["幅が 0 の PNG", png(0, 200)],
    ["高さが 0 の JPEG", jpeg(300, 0)],
    ["JPEG", jpeg(300, 200).slice(0, 12)],
    ["大きさの前に画像のデータがある JPEG", jpeg(300, 200, 0xc0, [0xff, 0xda, 0, 2])],
    ["大きさの前に終わる JPEG", jpeg(300, 200, 0xc0, [0xff, 0xd9, 0, 2])],
    ["ブロックの始まりが違う JPEG", jpeg(300, 200, 0xc0, [0, 0xe0, 0, 2])],
    ["WebP", webp("VP8 ", [0, 0, 0, 0x9d])],
    ["知らないブロックの WebP", webp("ALPH", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
  ];
  for (const [name, bytes] of cases) assert.equal(show(bytes), "broken", name);
});

test("上限ちょうどまで受け取る", () => {
  const cases: [number[], string][] = [
    [gif(10, 10), "gif 10x10"],
    [gif(10, 11), "too-many-pixels"],
    [gif(10, 8, 2), "gif 10x8"],
    [gif(10, 8, 3), "too-many-frames"],
    [gif(1, 10), "gif 1x10"],
    [gif(1, 11), "too-narrow"],
    [png(1000, 1000), "still 1000x1000"],
    [png(1000, 1001), "too-many-pixels"],
    [png(1000, 100), "still 1000x100"],
    [png(1001, 100), "too-narrow"],
  ];
  for (const [bytes, expected] of cases) assert.equal(show(bytes), expected);
});

test("本番の上限ちょうどまで受け取る", () => {
  const cases: [number[], string][] = [
    [gif(2000, 2000), "gif 2000x2000"],
    [gif(2000, 2001), "too-many-pixels"],
    [gif(10, 8, 1000), "gif 10x8"],
    [gif(10, 8, 1001), "too-many-frames"],
    [gif(10, 100), "gif 10x100"],
    [gif(10, 101), "too-narrow"],
    [png(10_000, 5000), "still 10000x5000"],
    [png(10_000, 5001), "too-many-pixels"],
    [png(1000, 100), "still 1000x100"],
    [png(1001, 100), "too-narrow"],
  ];
  for (const [bytes, expected] of cases) assert.equal(show(bytes, open), expected);
});

test("大きさの前に長い並びがある JPEG も、最後まで読む", () => {
  const cases: [string, number[]][] = [
    ["0xff", Array(1_000_000).fill(0xff)],
    ["短いブロック", Array.from({ length: 250_000 }, () => [0xff, 0xe0, 0, 2]).flat()],
  ];
  for (const [name, before] of cases) assert.equal(show(jpeg(300, 200, 0xc0, before)), "still 300x200", name);
});
