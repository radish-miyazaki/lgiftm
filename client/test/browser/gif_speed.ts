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
// 最後のコマが出るまでに、切り替わる回数
const CHANGES = 40;
// 最後のコマを待つ時間（ミリ秒）
const LIMIT = 20_000;

const paint = (red: number) => {
  const pixels = new Uint8ClampedArray(SIZE * SIZE * 4).fill(255);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([red, 0, 0], i);
  return pixels;
};

// 暗い 2 色を交互に出し、最後のコマだけを明るい赤にした GIF
function createGif(delay: number): string {
  const pictures = Array.from({ length: CHANGES + 1 }, (_, index) => ({
    pixels: paint(index === CHANGES ? 255 : (index % 2) * 60),
    delay,
  }));
  const [header, ...frames] = write({ width: SIZE, height: SIZE, colors: 64 }, pictures);
  // 先頭の 13 バイトの後ろにある、くり返しの指定を除き、最後のコマで止める
  return Buffer.concat([header!.subarray(0, 13), ...frames]).toString("base64");
}

// 横に並べた GIF のそれぞれが、最後のコマになっているか。
// drawImage に GIF を渡すと最初のコマを描くので、画面を撮った PNG から色を読む
const readEnds = (page: Page, png: Buffer) =>
  page.evaluate(
    async ([url, count, size]) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const context = new OffscreenCanvas(count * size, size).getContext("2d")!;
      context.drawImage(image, 0, 0);
      return Array.from(
        { length: count },
        (_, index) => context.getImageData((index + 0.5) * size, size / 2, 1, 1).data[0]! > 200,
      );
    },
    [`data:image/png;base64,${png.toString("base64")}`, DELAYS.length, SIZE] as const,
  );

for (const type of [chromium, webkit, firefox]) {
  test(`コマの時間が 0、1、2 の GIF を、プレビューと同じ速さで再生する: ${type.name()}`, async (t) => {
    const browser = await type.launch();
    t.after(() => browser.close());
    const reader = await browser.newPage();
    const page = await browser.newPage({ viewport: { width: DELAYS.length * SIZE, height: SIZE } });
    const images = DELAYS.map((delay) => `<img src="data:image/gif;base64,${createGif(delay)}">`);

    // 初めて撮って読むときは時間がかかるので、測る前に 1 回済ませる
    await readEnds(reader, await page.screenshot());

    const start = performance.now();
    // 画像が出る前の背景を、最後のコマと読み違えないように、黒にする
    await page.setContent(`<style>body { display: flex; margin: 0; background: #000 }</style>${images.join("")}`);
    // 最後のコマを初めて見た時刻
    const ends = new Map<number, number>();
    while (ends.size < DELAYS.length && performance.now() - start < LIMIT) {
      // 続けて撮ると描画を待たせることがあるので、間を空ける
      await setTimeout(100);
      const png = await page.screenshot();
      const time = performance.now() - start;
      for (const [index, isEnd] of (await readEnds(reader, png)).entries()) {
        if (isEnd && !ends.has(index)) ends.set(index, time);
      }
    }

    const finished = DELAYS.filter((_, index) => ends.has(index));
    assert.deepEqual(
      finished,
      DELAYS,
      `${LIMIT / 1000} 秒の間に最後のコマになった GIF の、コマの時間: ${finished.join("、") || "なし"}`,
    );

    // 1 コマの時間（ミリ秒）
    const intervals = DELAYS.map((_, index) => ends.get(index)! / CHANGES);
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
