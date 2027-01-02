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

// 暗い赤を 2 色、交互に出し、最後のコマだけを明るい赤にした GIF。画像が出る前の黒い背景とも見分けられる
function createGif(delay: number): string {
  const pictures = Array.from({ length: CHANGES + 1 }, (_, index) => ({
    pixels: paint(index === CHANGES ? 255 : 30 + (index % 2) * 60),
    delay,
  }));
  const [header, ...frames] = write({ width: SIZE, height: SIZE, colors: 64 }, pictures);
  // 先頭の 13 バイトの後ろにある、くり返しの指定を除き、最後のコマで止める
  return Buffer.concat([header!.subarray(0, 13), ...frames]).toString("base64");
}

// 横に並べた GIF の、それぞれの色（赤、緑、青）。
// drawImage に GIF を渡すと最初のコマを描くので、画面を撮った PNG から色を読む
const readColors = (page: Page, png: Buffer) =>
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

// 白い画面を最後のコマと読み違えないように、緑と青も見る
const isEnd = ([red, green, blue]: readonly [number, number, number]) => red > 200 && green < 50 && blue < 50;

for (const type of [chromium, webkit, firefox]) {
  test(`コマの時間が 0、1、2 の GIF を、プレビューと同じ速さで再生する: ${type.name()}`, async (t) => {
    const browser = await type.launch();
    t.after(() => browser.close());
    const reader = await browser.newPage();
    const page = await browser.newPage({ viewport: { width: DELAYS.length * SIZE, height: SIZE } });
    const images = DELAYS.map((delay) => `<img src="data:image/gif;base64,${createGif(delay)}">`);

    // 初めて撮って読むときは時間がかかるので、測る前に 1 回済ませる
    await readColors(reader, await page.screenshot());

    const start = performance.now();
    await page.setContent(`<style>body { display: flex; margin: 0; background: #000 }</style>${images.join("")}`);
    // 最後のコマを初めて見た時刻
    const ends = new Map<number, number>();
    // GIF ごとの、見えた色（見えた順で、同じ色は 1 回だけ）と、最後に読んだ色
    const seen = DELAYS.map(() => new Set<string>());
    let last: string[] = [];
    while (ends.size < DELAYS.length && performance.now() - start < LIMIT) {
      // 続けて撮ると描画を待たせることがあるので、間を空ける
      await setTimeout(100);
      const png = await page.screenshot();
      const time = performance.now() - start;
      const colors = await readColors(reader, png);
      last = colors.map((color) => color.join(" "));
      for (const [index, color] of colors.entries()) {
        seen[index]!.add(color.join(" "));
        if (isEnd(color) && !ends.has(index)) ends.set(index, time);
      }
    }
    for (const [index, delay] of DELAYS.entries()) {
      const end = ends.get(index)?.toFixed(0) ?? "なし";
      t.diagnostic(
        `${type.name()}: コマの時間 ${delay}: 見えた色 ${[...seen[index]!].join(" → ")}、最後に読んだ色 ${last[index]}、最後のコマを見た時刻（ミリ秒） ${end}`,
      );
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
