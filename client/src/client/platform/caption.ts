// 画像に載せる文字を描く。プレビューと書き出しの両方で使う。

type Style = CanvasRenderingContext2D["fillStyle"];
type Extent =
  "actualBoundingBoxLeft" | "actualBoundingBoxRight" | "actualBoundingBoxAscent" | "actualBoundingBoxDescent";
// 画面と Web Worker の、どちらの Canvas でもよいように、使うものだけ
export type Context = {
  font: string;
  lineJoin: CanvasLineJoin;
  lineWidth: number;
  strokeStyle: Style;
  fillStyle: Style;
  measureText(text: string): Pick<TextMetrics, Extent>;
  strokeText(text: string, x: number, y: number): void;
  fillText(text: string, x: number, y: number): void;
};

const TEXT = "LGTM";
// Firefox の system-ui は、画面と Web Worker で違う書体になることがあるので、書体の名前を先に書く
const FONT = "Arial, sans-serif";
// 縁取りも含めた文字の、画像の幅と高さに対する割合の上限
const MAX_WIDTH = 0.72;
const MAX_HEIGHT = 0.4;
// 文字の大きさに対する、縁取りの太さの割合。縁取りの半分は、文字の外側に出る
const OUTLINE = 0.16;
// 幅と高さを測るときの、文字の大きさ
const SAMPLE_SIZE = 100;

export function drawCaption(context: Context, width: number, height: number) {
  const setSize = (size: number) => (context.font = `900 ${size}px ${FONT}`);

  setSize(SAMPLE_SIZE);
  const sample = context.measureText(TEXT);
  const left = sample.actualBoundingBoxLeft / SAMPLE_SIZE;
  const right = sample.actualBoundingBoxRight / SAMPLE_SIZE;
  const top = sample.actualBoundingBoxAscent / SAMPLE_SIZE;
  const bottom = sample.actualBoundingBoxDescent / SAMPLE_SIZE;
  const size = Math.min(
    (width * MAX_WIDTH) / (left + right + OUTLINE),
    (height * MAX_HEIGHT) / (top + bottom + OUTLINE),
  );

  setSize(size);
  const x = (width + (left - right) * size) / 2;
  const y = (height + (top - bottom) * size) / 2;
  context.lineJoin = "round";
  context.lineWidth = size * OUTLINE;
  context.strokeStyle = "#111";
  context.fillStyle = "#fff";
  context.strokeText(TEXT, x, y);
  context.fillText(TEXT, x, y);
}
