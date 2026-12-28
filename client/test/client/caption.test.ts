// 文字の大きさに比例した幅と高さを返す偽の Canvas に描き、描いた範囲を調べる。
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Context, drawCaption } from "../../build/dev/javascript/client/client/platform/caption.ts";

// 100px の文字の、描き始めの位置から上下左右の端までの長さ
type Extent = { left: number; right: number; top: number; bottom: number };

function draw(width: number, height: number, extent: Extent) {
  const size = () => Number(/ (\S+)px /.exec(context.font)![1]) / 100;
  const calls: { kind: string; color: unknown; left: number; right: number; top: number; bottom: number }[] = [];
  const record = (kind: string, outline: number, color: unknown) => (_: string, x: number, y: number) => {
    calls.push({
      kind,
      color,
      left: x - extent.left * size() - outline / 2,
      right: x + extent.right * size() + outline / 2,
      top: y - extent.top * size() - outline / 2,
      bottom: y + extent.bottom * size() + outline / 2,
    });
  };
  const context: Context = {
    font: "",
    lineJoin: "miter",
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 0,
    measureText: () => ({
      actualBoundingBoxLeft: extent.left * size(),
      actualBoundingBoxRight: extent.right * size(),
      actualBoundingBoxAscent: extent.top * size(),
      actualBoundingBoxDescent: extent.bottom * size(),
    }),
    strokeText: (text: string, x: number, y: number) =>
      record("stroke", context.lineWidth, context.strokeStyle)(text, x, y),
    fillText: (text: string, x: number, y: number) => record("fill", 0, context.fillStyle)(text, x, y),
  };
  drawCaption(context, width, height);
  return calls;
}

const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} と ${expected}`);

for (const [name, width, height, extent] of [
  ["横長", 480, 270, { left: -5, right: 260, top: 73, bottom: 2 }],
  ["縦長", 270, 480, { left: -5, right: 260, top: 73, bottom: 2 }],
  ["幅が 10 倍", 240, 24, { left: 0, right: 200, top: 70, bottom: 0 }],
  ["高さが 10 倍", 24, 240, { left: 0, right: 200, top: 70, bottom: 0 }],
] as const) {
  test(`縁取りも含めて、画像の真ん中に収める: ${name}`, () => {
    const [stroke, fill] = draw(width, height, extent);
    assert.deepEqual([stroke!.kind, fill!.kind], ["stroke", "fill"]);
    assert.notEqual(stroke!.color, fill!.color);
    near((stroke!.left + stroke!.right) / 2, width / 2);
    near((stroke!.top + stroke!.bottom) / 2, height / 2);
    // 幅か高さの、先に上限に届くほうに合わせる
    const wide = (stroke!.right - stroke!.left) / width;
    const tall = (stroke!.bottom - stroke!.top) / height;
    near(Math.max(wide / 0.72, tall / 0.4), 1);
  });
}
