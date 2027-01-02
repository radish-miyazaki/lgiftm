// 時間の短い GIF のコマを、本物のブラウザが、画面のプレビューと同じ速さで切り替えるかを確かめる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { chromium, firefox, type Page, webkit } from "playwright-core";
import { Result$Ok$0, toList } from "../../build/dev/javascript/client/gleam.mjs";
import * as source from "../../build/dev/javascript/client/client/source.mjs";
import { write } from "../../src/client/gif/gif_writer.ts";

// ファイルに書く、1 コマの時間（1/100 秒）
const DELAYS = [0, 1, 2, 10];
const SIZE = 10;
// 1 周のコマの数。1 コマが 20 ミリ秒でも、同じ色が 400 ミリ秒続く
const FRAMES = 40;
// すべての GIF の 2 周目が終わるまで待つ時間（ミリ秒）
const LIMIT = 20_000;

type Color = readonly [red: number, green: number, blue: number];

const paint = (color: Color) => {
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4).fill(255);
  for (let i = 0; i < pixels.length; i += 4) pixels.set(color, i);
  return pixels;
};

// 前半のコマが赤、後半のコマが青で、ずっとくり返す GIF
function createGif(delay: number): string {
  const pictures = Array.from({ length: FRAMES }, (_, index) => ({
    pixels: paint(index < FRAMES / 2 ? [255, 0, 0] : [0, 0, 255]),
    delay,
  }));
  return Buffer.concat([...write({ width: SIZE, height: SIZE, colors: 64 }, pictures)]).toString("base64");
}

// 横に並べた GIF の、それぞれの色。
// drawImage に GIF を渡すと最初のコマを描くので、画面を撮った PNG から色を読む
const readColors = (page: Page, png: Buffer): Promise<Color[]> =>
  page.evaluate(
    async ([url, count, size]) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const context = new OffscreenCanvas(count * size, size).getContext("2d")!;
      context.drawImage(image, 0, 0);
      return Array.from({ length: count }, (_, index) => {
        const [red, green, blue] = context.getImageData((index + 0.5) * size, size / 2, 1, 1).data;
        return [red!, green!, blue!] as const;
      });
    },
    [`data:image/png;base64,${png.toString("base64")}`, DELAYS.length, SIZE] as const,
  );

// 画像が出る前の白や黒は、どちらでもない
const isRed = ([red, green, blue]: Color) => red > 200 && green < 50 && blue < 50;
const isBlue = ([red, green, blue]: Color) => red < 50 && green < 50 && blue > 200;

for (const type of [chromium, webkit, firefox]) {
  test(`コマの時間が 0、1、2 の GIF を、プレビューと同じ速さで再生する: ${type.name()}`, async (t) => {
    const browser = await type.launch();
    t.after(() => browser.close());
    const reader = await browser.newPage();
    const page = await browser.newPage({ viewport: { width: DELAYS.length * SIZE, height: SIZE } });
    const images = DELAYS.map((delay) => `<img src="data:image/gif;base64,${createGif(delay)}">`);

    // 初めて撮って読むときは時間がかかるので、測る前に 1 回済ませる
    await readColors(reader, await page.screenshot());

    const begin = performance.now();
    await page.setContent(`<style>body { display: flex; margin: 0 }</style>${images.join("")}`);
    // 青から赤に戻ったのを見た時刻。2 周目の始まりから並ぶ
    const gifs = DELAYS.map((delay) => ({ delay, wasBlue: false, starts: new Array<number>() }));
    while (gifs.some(({ starts }) => starts.length < 2) && performance.now() - begin < LIMIT) {
      // 続けて撮ると描画を待たせることがあるので、間を空ける
      await setTimeout(100);
      const png = await page.screenshot();
      const time = performance.now() - begin;
      const colors = await readColors(reader, png);
      for (const [index, gif] of gifs.entries()) {
        const color = colors[index]!;
        if (gif.wasBlue && isRed(color)) gif.starts.push(time);
        if (isRed(color) || isBlue(color)) gif.wasBlue = isBlue(color);
      }
    }

    for (const { delay, starts } of gifs) {
      const laps = starts.map((time, index) => (time - (starts[index - 1] ?? 0)).toFixed(0));
      t.diagnostic(
        `${type.name()}: コマの時間 ${delay}: 1 周目からの、1 周の時間（ミリ秒） ${laps.join("、") || "なし"}`,
      );
    }
    const finished = gifs.filter(({ starts }) => starts.length >= 2).map(({ delay }) => delay);
    assert.deepEqual(
      finished,
      DELAYS,
      `${LIMIT / 1000} 秒の間に 2 周目が終わった GIF の、コマの時間: ${finished.join("、") || "なし"}`,
    );

    // 2 周目からの、1 コマの時間（ミリ秒）
    const intervals = gifs.map(({ starts }) => (starts.at(-1)! - starts[0]!) / (starts.length - 1) / FRAMES);
    t.diagnostic(`${type.name()}: ${intervals.map((interval) => interval.toFixed(1)).join("、")}`);
    const animation = Result$Ok$0(source.new_animation(toList(DELAYS)))!;
    // 20 と 100 のどちらに近いかだけを見る
    assert.deepEqual(
      intervals.map((interval) => (interval < 60 ? 20 : 100)),
      source
        .delays(animation)
        .toArray()
        .map((delay) => delay * 10),
    );
  });
}
