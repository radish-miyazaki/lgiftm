import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseColors } from "../../src/client/gif/color_table.ts";

const image = (...colors: number[][]) => Uint8ClampedArray.from(colors.flatMap((color) => [...color, 255]));

// 選んだ色と、画素ごとの色の番号から、置き換えた後の色を返す
function replace(pixels: Uint8ClampedArray, limit: number) {
  const targets = new Uint8Array(pixels.length / 4).fill(1);
  const table = chooseColors(pixels, targets, limit);
  return {
    count: table.length / 3,
    colors: Array.from(targets, (index) => [...table.subarray((index - 1) * 3, index * 3)]),
  };
}

test("隣り合う段階の色も、分けて選ぶ", () => {
  const colors = [
    [0, 0, 0],
    [4, 4, 4],
    [8, 8, 8],
  ];
  assert.deepEqual(replace(image(...colors), 3), { count: 3, colors });
});

test("いちばん明るい段階の色も、分けて選ぶ", () => {
  const colors = [
    [248, 248, 248],
    [252, 252, 252],
  ];
  assert.deepEqual(replace(image(...colors), 2), { count: 2, colors });
});

test("平均は四捨五入する", () => {
  const rounded = [2, 0, 0];
  assert.deepEqual(replace(image([0, 0, 0], [3, 0, 0]), 2), { count: 1, colors: [rounded, rounded] });
});

test("色や画素が多いグループではなく、分けると差が最も減るグループから分ける", () => {
  const bright = [200, 204, 208].flatMap((red) => Array(3).fill([red, 0, 0]));
  const dark = [
    [0, 0, 0],
    [0, 50, 0],
  ];
  const pixels = image(...bright, ...dark);
  const colors = [...bright.map(() => [204, 0, 0]), ...dark];
  assert.deepEqual(replace(pixels, 3), { count: 3, colors });
});

test("使われている色の数より多くは選ばない", () => {
  const colors = [
    [200, 0, 0],
    [0, 0, 90],
    [200, 0, 0],
  ];
  assert.deepEqual(replace(image(...colors), 255), { count: 2, colors });
});

test("足りないときは、差が小さい色をまとめ、画素の数で重みを付けた平均にする", () => {
  const pixels = image([0, 0, 0], [0, 0, 0], [0, 0, 0], [40, 0, 0], [0, 250, 0]);
  const dark = [10, 0, 0];
  assert.deepEqual(replace(pixels, 2), { count: 2, colors: [dark, dark, dark, dark, [0, 250, 0]] });
});

test("対象の画素だけから選び、対象でない画素の番号は 0 のままにする", () => {
  const targets = Uint8Array.of(0, 1, 0);
  assert.deepEqual([...chooseColors(image([1, 2, 3], [90, 80, 70], [200, 200, 200]), targets, 2)], [90, 80, 70]);
  assert.deepEqual([...targets], [0, 1, 0]);
  assert.equal(chooseColors(image([1, 2, 3]), Uint8Array.of(0), 2).length, 0);
});
