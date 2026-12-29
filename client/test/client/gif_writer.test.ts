import assert from "node:assert/strict";
import { test } from "node:test";
import {
  check,
  frame_count,
  height as heightOf,
  width as widthOf,
} from "../../../server/build/dev/javascript/server/server/image/gif.mjs";
import { BitArray$BitArray, Result$isOk, Result$Ok$0 } from "../../../server/build/dev/javascript/server/gleam.mjs";
import { compose, type Gif, read } from "../../src/client/gif/gif_reader.ts";
import { type Options, type Picture, write } from "../../src/client/gif/gif_writer.ts";

type Color = readonly [number, number, number];
type Paint = (x: number, y: number) => Color;

const paint = ({ width, height }: { width: number; height: number }, colorAt: Paint) => {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) pixels.set([...colorAt(i % width, Math.floor(i / width)), 255], i * 4);
  return pixels;
};

const save = (options: Options, pictures: Iterable<Picture>) =>
  new Uint8Array(Buffer.concat([...write(options, pictures)]));

function open(bytes: Uint8Array): Gif {
  const result = read(bytes, { pixels: 1_000_000, frames: 1_000 });
  if ("error" in result) assert.fail(JSON.stringify(result.error));
  return result.gif;
}

const screens = (gif: Gif) => Array.from(compose(gif), (pixels) => pixels.slice());

// 種を固定した乱数
function createRandom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

const RED: Color = [255, 0, 0];
const GREEN: Color = [0, 255, 0];
const BLUE: Color = [0, 0, 255];

test("読み直すと、大きさ、コマの時間、画素が元と同じになる", () => {
  const size = { width: 20, height: 16 };
  const pictures = [
    { pixels: paint(size, (x) => (x < 10 ? RED : GREEN)), delay: 2 },
    { pixels: paint(size, (x, y) => (x < 10 ? RED : y < 8 ? BLUE : GREEN)), delay: 300 },
    { pixels: paint(size, () => GREEN), delay: 7 },
  ];
  const gif = open(save({ ...size, colors: 256 }, pictures));
  assert.deepEqual([gif.width, gif.height], [20, 16]);
  assert.deepEqual(
    gif.frames.map((frame) => frame.delay),
    [2, 300, 7],
  );
  assert.deepEqual(
    screens(gif),
    pictures.map((picture) => picture.pixels),
  );
});

test("変わった範囲だけを書く", () => {
  const size = { width: 20, height: 16 };
  const before = paint(size, () => RED);
  const after = paint(size, (x, y) => (x >= 3 && x < 8 && y >= 5 && y < 7 ? BLUE : RED));
  const gif = open(
    save(
      { ...size, colors: 64 },
      [before, after, after].map((pixels) => ({ pixels, delay: 5 })),
    ),
  );
  assert.deepEqual(
    gif.frames.map(({ x, y, width, height }) => [x, y, width, height]),
    [
      [0, 0, 20, 16],
      [3, 5, 5, 2],
      // 何も変わらなくても、コマは残す
      [0, 0, 1, 1],
    ],
  );
  assert.deepEqual(screens(gif), [before, after, after]);
});

test("選べる数までの色は、辞書がいっぱいになる大きさの画像でも、そのまま残る", () => {
  const size = { width: 301, height: 173 };
  for (const colors of [64, 128, 256] as const) {
    const random = createRandom(colors);
    // 段階の違う色を、透明の分を除いた数だけ使う
    const palette = Array.from({ length: colors - 1 }, (_, i): Color => [
      (i & 7) * 36,
      ((i >> 3) & 7) * 36,
      (i >> 6) * 80,
    ]);
    const pictures = [0, 1].map(() => ({ pixels: paint(size, () => palette[random(palette.length)]!), delay: 4 }));
    const gif = open(save({ ...size, colors }, pictures));
    const isSame = screens(gif).map((pixels, i) => Buffer.from(pixels).equals(Buffer.from(pictures[i]!.pixels)));
    assert.deepEqual(isSame, [true, true], `${colors} 色`);
  }
});

const differences = (a: Uint8ClampedArray, b: Uint8ClampedArray) =>
  Array.from({ length: a.length / 4 }, (_, i) =>
    [0, 1, 2].reduce((total, channel) => total + (a[i * 4 + channel]! - b[i * 4 + channel]!) ** 2, 0),
  );
const average = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length;

test("色が多い画像は、近い色に置き換える", () => {
  const size = { width: 128, height: 96 };
  const pixels = paint(size, (x, y) => [x * 2, y * 2, 255 - x - y]);
  const errors = ([64, 128, 256] as const).map((colors) => {
    const gif = open(save({ ...size, colors }, [{ pixels, delay: 5 }]));
    assert.ok(gif.frames[0]!.colors.length <= colors * 3);
    return average(differences(screens(gif)[0]!, pixels));
  });
  const [few, some, many] = errors;
  assert.ok(few! > some! && some! > many!, String(errors));
  assert.ok(many! < 60, String(errors));
});

test("少しずつ変わる色は、差がたまる前に描き直す", () => {
  const size = { width: 16, height: 16 };
  const pictures = Array.from({ length: 60 }, (_, i) => ({
    pixels: paint(size, () => [i * 2, 60, 200 - i]),
    delay: 4,
  }));
  const gif = open(save({ ...size, colors: 256 }, pictures));
  const largest = screens(gif).map((pixels, i) => Math.max(...differences(pixels, pictures[i]!.pixels)));
  assert.ok(Math.max(...largest) <= 48, String(largest));
  // 差が小さい間は、描き直さない
  assert.ok(gif.frames.some((frame) => frame.width === 1));
});

test("差が小さい色は、圧縮のときに近い色に代え、差が大きい色は代えない", () => {
  const size = { width: 64, height: 64 };
  const drawNoise = ([red, green, blue]: Color) => {
    const random = createRandom(3);
    const palette = [0, 1, 2, 3].map((i): Color => [100 + i * red, 100 + i * green, 100 + i * blue]);
    const pixels = paint(size, () => palette[random(4)]!);
    const bytes = save({ ...size, colors: 64 }, [{ pixels, delay: 5 }]);
    return { length: bytes.length, largest: Math.max(...differences(screens(open(bytes))[0]!, pixels)) };
  };
  // 隣の色との差の 2 乗の合計は、150 と 152
  const [near, far] = [drawNoise([5, 10, 5]), drawNoise([2, 12, 2])];
  assert.deepEqual([near.largest, far.largest], [150, 0]);
  assert.ok(near.length < far.length, `${near.length} ${far.length}`);
});

test("代えられる色がいくつかあれば、最も近い色に代える", () => {
  const options = { width: 6, height: 1, colors: 64 } as const;
  // 青の次に遠い色と近い色が続いた後、青の次に 112 が続く
  for (const [far, near] of [
    [100, 116],
    [124, 108],
  ] as const) {
    const reds = [0, far, 0, near, 0, 112];
    const pixels = paint(options, (x) => (x % 2 === 0 ? BLUE : [reds[x]!, 0, 0]));
    const [screen] = screens(open(save(options, [{ pixels, delay: 5 }])));
    assert.deepEqual([screen![4], screen![12], screen![20]], [far, near, near]);
  }
});

test("描き直さない部分は、近い色に代えても変わらない", () => {
  const size = { width: 64, height: 32 };
  const random = createRandom(5);
  const before = paint(size, () => [100 + random(4) * 12, 100, 100]);
  // 市松模様のマスだけを、近い色の混ざった別の色に変える
  const isChanged = (x: number, y: number) => ((x >> 2) + (y >> 2)) % 2 === 0;
  const after = before.slice();
  for (let i = 0; i < size.width * size.height; i++)
    if (isChanged(i % size.width, Math.floor(i / size.width))) after.set([40, 40, 40 + random(4) * 12], i * 4);
  const pictures = [before, after].map((pixels) => ({ pixels, delay: 5 }));
  const [first, second] = screens(open(save({ ...size, colors: 64 }, pictures)));
  const moved = differences(first!, second!);
  for (const [i, value] of moved.entries())
    assert.equal(value > 0, isChanged(i % size.width, Math.floor(i / size.width)), `${i} 番目の画素`);
});

test("近い色に代えた画素は、代えた後の色と比べて、描き直すかを決める", () => {
  const size = { width: 64, height: 16 };
  const dot = 64 * 8 + 20;
  const dotted = (red: number) => {
    const pixels = paint(size, () => [0, 0, 0]);
    pixels[dot * 4] = red;
    return pixels;
  };
  // 12 の点は、周りの 0 に代えて描かれる。5 は、12 とは差があり、0 には近い
  const gif = open(
    save(
      { ...size, colors: 64 },
      [dotted(12), dotted(5)].map((pixels) => ({ pixels, delay: 5 })),
    ),
  );
  assert.equal(screens(gif)[0]![dot * 4], 0);
  assert.equal(gif.frames[1]!.width, 1);
  assert.equal(gif.frames[1]!.x, 0);
});

// 2 コマ目に描き直した幅。描き直さなければ 1 になる
function redrawnWidth(before: Paint, after: Paint, colors: Options["colors"] = 256) {
  const size = { width: 128, height: 96 };
  const pictures = [before, after].map((colorAt) => ({ pixels: paint(size, colorAt), delay: 5 }));
  return open(save({ ...size, colors }, pictures)).frames[1]!.width;
}

test("動かない画像は、減色で差が残っていても描き直さない", () => {
  const gradient: Paint = (x, y) => [x * 2, y * 2, 255 - x - y];
  assert.equal(redrawnWidth(gradient, gradient, 64), 1);
});

test("色の差が小さければ描き直さず、少しでも超えれば描き直す", () => {
  const gray: Paint = () => [100, 100, 100];
  assert.equal(
    redrawnWidth(gray, () => [104, 104, 104]),
    1,
  );
  assert.equal(
    redrawnWidth(gray, () => [107, 100, 100]),
    128,
  );
});

test("前の画像との差が大きくても、描いてある色に近ければ描き直さない", () => {
  // 0 と 3 は、まとめて 2 で描かれる
  assert.equal(
    redrawnWidth(
      (x) => [(x % 2) * 3, 0, 0],
      () => [8, 0, 0],
    ),
    1,
  );
});

test("画素のデータは 2 ビット以上で表し、終わりの符号で閉じる", () => {
  const options = { width: 3, height: 1, colors: 64 } as const;
  const flat = open(save(options, [{ pixels: paint(options, () => RED), delay: 5 }]));
  assert.equal(flat.frames[0]!.minCodeSize, 2);
  // 消す符号と 3 画素が 3 ビットずつ、終わりの符号 5 が 4 ビットで、ちょうど 2 バイトになる
  const bytes = save(options, [{ pixels: paint(options, (x) => [RED, GREEN, BLUE][x]!), delay: 5 }]);
  const [length, , last, ...rest] = bytes.slice(-5);
  assert.deepEqual([length, last! >> 4, rest], [2, 5, [0, 0x3b]]);
});

test("終わりの符号も、読む側が辞書に足した列に合わせた長さで書く", () => {
  const options = { width: 12, height: 1, colors: 64 } as const;
  const pixels = paint(options, (x) => ({ R: RED, G: GREEN, B: BLUE })["RRGGRBRRBBGB"[x]!]!);
  const bytes = save(options, [{ pixels, delay: 5 }]);
  // 終わりの符号が 1 ビットでも短いと、6 バイトになる
  assert.equal(bytes[open(bytes).frames[0]!.dataOffset], 7);
});

test("画像を 1 つずつ取り出し、使い終えてから次を取り出す", () => {
  const size = { width: 16, height: 16 };
  const pixels = paint(size, () => RED);
  let taken = 0;
  function* pictures() {
    for (const color of [RED, GREEN, BLUE]) {
      taken++;
      // 同じ配列を書き換えて使う
      pixels.set(paint(size, () => color));
      yield { pixels, delay: 5 };
    }
  }
  const chunks: Uint8Array[] = [];
  const counts: number[] = [];
  for (const chunk of write({ ...size, colors: 64 }, pictures())) {
    chunks.push(chunk);
    counts.push(taken);
  }
  assert.deepEqual(counts, [0, 1, 2, 3, 3]);
  const last = screens(open(new Uint8Array(Buffer.concat(chunks))));
  assert.deepEqual(
    last.map((screen) => [...screen.subarray(0, 3)]),
    [RED, GREEN, BLUE],
  );
});

function assertAccepted(bytes: Uint8Array, expected: [number, number, number], name: string) {
  const result = check(BitArray$BitArray(bytes));
  if (!Result$isOk(result)) assert.fail(`${name}: ${JSON.stringify(result)}`);
  const gif = Result$Ok$0(result)!;
  assert.deepEqual([widthOf(gif), heightOf(gif), frame_count(gif)], expected, name);
}

test("サーバーの検査を通る", () => {
  const random = createRandom(7);
  const noise: Paint = () => [random(256), random(256), random(256)];
  const flat: Paint = () => RED;
  const gradient: Paint = (x, y) => [x & 255, y & 255, (x + y) & 255];
  for (const colors of [64, 128, 256] as const) {
    for (const [width, height] of [
      [16, 16],
      [640, 16],
      [16, 640],
      [640, 640],
    ] as const) {
      const size = { width, height };
      const pictures = [flat, gradient, noise, noise, flat].map((colorAt) => ({
        pixels: paint(size, colorAt),
        delay: 2,
      }));
      assertAccepted(save({ ...size, colors }, pictures), [width, height, 5], `${width}×${height}、${colors} 色`);
    }
  }
});

test("画素のデータがどの長さでも、サーバーの検査を通る", () => {
  const random = createRandom(11);
  const remainders = new Set<number>();
  for (let i = 0; i < 1_500; i++) {
    const size = { width: 16 + random(30), height: 16 + random(8) };
    const pixels = paint(size, () => [random(4) * 80, random(4) * 80, random(3) * 80]);
    const bytes = save({ ...size, colors: 64 }, [{ pixels, delay: 2 }]);
    assertAccepted(bytes, [size.width, size.height, 1], `${i} 回目`);
    let at = open(bytes).frames[0]!.dataOffset;
    while (bytes[at] === 255) at += 256;
    remainders.add(bytes[at]!);
  }
  // 最後の区切りが 255 バイトちょうどで終わるものも、含まれている
  assert.ok(remainders.has(0) && remainders.has(1) && remainders.has(254), String(remainders.size));
});

test("300 コマの GIF も、サーバーの検査を通る", () => {
  const size = { width: 16, height: 16 };
  const pictures = Array.from({ length: 300 }, (_, i) => ({
    pixels: paint(size, (x) => (x === i % 16 ? RED : BLUE)),
    delay: 2,
  }));
  assertAccepted(save({ ...size, colors: 64 }, pictures), [16, 16, 300], "300 コマ");
});
