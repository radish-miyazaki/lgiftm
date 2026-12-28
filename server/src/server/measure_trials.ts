// 保存した GIF を、自分を呼んで範囲ごとに確かめる形と、別の名前に写す形。測り終えたら消す
import { Result$isOk } from "../gleam.mjs";
import { key } from "./image.mjs";
import { check_size } from "./upload.mjs";

type ImageId = Parameters<typeof key>[0];
type Stored = { etag: string; size: number };

// R2Bucket のうち、使うものだけ
export type TrialBucket = {
  // onlyIf に合わないときは、body のないものを返す
  get(
    key: string,
    options: { onlyIf: { etagMatches: string }; range?: { offset: number; length: number } },
  ): Promise<{ etag: string; body?: ReadableStream } | null>;
  head(key: string): Promise<Stored | null>;
  put(key: string, value: ReadableStream, options: { httpMetadata: { contentType: string } }): Promise<Stored | null>;
};

// 次に読む位置と、そこまでに読んだもの
type Progress = { offset: number; frames: number; isInImage: boolean };
type PartInput = { key: string; image: Stored; progress: Progress; length: number };

// 自分を呼ぶ入口。1 回呼ぶごとに、別の実行になる
export type Parts = {
  checkPart(input: PartInput): Promise<Progress | undefined>;
  copy(from: string, to: string, etag: string): Promise<boolean>;
  spin(): Promise<number>;
};
type Input = { request: Request; bucket: TrialBucket; parts: Parts; id: ImageId };

const OPTIONS = { httpMetadata: { contentType: "image/gif" } };
const SPINS = 30;

const encode = (text: string) => new TextEncoder().encode(text);
const SIGNATURE = encode("GIF89a");
const LOOP = Uint8Array.of(0x21, 0xff, 11, ...encode("NETSCAPE2.0"), 3, 1, 0, 0, 0);
const GRAPHIC_CONTROL = Uint8Array.of(0x21, 0xf9, 4);
const IMAGE_DESCRIPTOR = 0x2c;
const TRAILER = 0x3b;
const MAX_SUB_BLOCK = 255;
// Graphic Control Extension から、画像データの最初の 1 バイトまでの、いちばん長い場合
const MAX_FRAME_HEAD = 8 + 10 + 768 + 1 + 1;

const colorTableLength = (flags = 0) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);

// bytes は、progress の位置から始まる範囲。形が合わなければ undefined を返す。
// ブロックの並びだけを確かめる。画面の大きさ、コマの位置、コマの数の上限は確かめない
function scan(bytes: Uint8Array, { offset, frames, isInImage }: Progress, size: number): Progress | undefined {
  const { length } = bytes;
  const isLast = offset + length === size;
  const matches = (start: number, expected: Uint8Array) => expected.every((byte, i) => bytes[start + i] === byte);
  let at = 0;
  // 範囲が足りないとき。最後の範囲なら、途中で終わった GIF
  const next = () =>
    isLast || at === 0 || offset + at >= size ? undefined : { offset: offset + at, frames, isInImage };

  if (offset === 0) {
    if (!matches(0, SIGNATURE)) return undefined;
    at = 13 + colorTableLength(bytes[10]);
    if (!matches(at, LOOP)) return undefined;
    at += LOOP.length;
  }
  for (;;) {
    if (isInImage) {
      while (bytes[at] === MAX_SUB_BLOCK) at += 1 + MAX_SUB_BLOCK;
      const last = bytes[at];
      const end = last ? at + 1 + last : at;
      if (last === undefined || end >= length) return next();
      if (bytes[end] !== 0) return undefined;
      at = end + 1;
      isInImage = false;
    }
    if (!isLast && at + MAX_FRAME_HEAD > length) return next();
    if (bytes[at] === TRAILER) {
      return isLast && at === length - 1 && frames > 0 ? { offset: size, frames, isInImage } : undefined;
    }
    if (!matches(at, GRAPHIC_CONTROL) || bytes[at + 7] !== 0 || bytes[at + 8] !== IMAGE_DESCRIPTOR) return undefined;
    frames++;
    at += 18 + colorTableLength(bytes[at + 17]) + 1;
    if (bytes[at] === 0) return undefined;
    isInImage = true;
  }
}

// workers-types の read には、min がない
type Reader = {
  read(view: Uint8Array, options: { min: number }): Promise<{ value?: Uint8Array | undefined }>;
};

// R2 から範囲を 1 回で読んで、続きを確かめる
export async function checkPart(
  bucket: TrialBucket,
  { key, image: { etag, size }, progress, length }: PartInput,
): Promise<Progress | undefined> {
  const range = { offset: progress.offset, length: Math.min(length, size - progress.offset) };
  const image = await bucket.get(key, { onlyIf: { etagMatches: etag }, range });
  if (!image?.body) return undefined;
  const reader: Reader = image.body.getReader({ mode: "byob" });
  const { value } = await reader.read(new Uint8Array(range.length), { min: range.length });
  if (value?.byteLength !== range.length) throw new Error("範囲が途中で終わった");
  return scan(value, progress, size);
}

// 中身を読まずに写す
export async function copy(bucket: TrialBucket, from: string, to: string, etag: string): Promise<boolean> {
  const image = await bucket.get(from, { onlyIf: { etagMatches: etag } });
  if (!image?.body) return false;
  await bucket.put(to, image.body, OPTIONS);
  return true;
}

// 計算だけをする
export function spin(): number {
  let value = 1;
  for (let i = 0; i < 2_500_000; i++) value = (Math.imul(value, 1_103_515_245) + 12_345) | 0;
  return value;
}

async function checkParts(parts: Parts, key: string, image: Stored, length: number): Promise<boolean> {
  if (!Result$isOk(check_size(image.size))) return false;
  let progress: Progress = { offset: 0, frames: 0, isInImage: false };
  while (progress.offset < image.size) {
    const next = await parts.checkPart({ key, image, progress, length });
    if (!next) return false;
    progress = next;
  }
  return true;
}

// 写し先も、測定用の 10 個の名前の中にする
const copyKey = (from: string) => from.replace(/\d(?=\.gif$)/, (last) => String((Number(last) + 5) % 10));

// 種類の名前と処理。GIF として受け取れないか、画像がなければ false を返す
export const trials = new Map<string, (input: Input) => Promise<boolean>>([
  // 本文を読まずに保存してから、512KB ずつ確かめる。断ったものも、消すまで bucket に残る
  [
    "store-512k",
    async ({ request, bucket, parts, id }) => {
      if (!request.body) return false;
      const image = await bucket.put(key(id), request.body, OPTIONS);
      return image !== null && checkParts(parts, key(id), { etag: image.etag, size: image.size }, 512 * 1024);
    },
  ],
  // 保存してある画像を、256KB ずつ確かめる
  [
    "check-256k",
    async ({ bucket, parts, id }) => {
      const image = await bucket.head(key(id));
      return image !== null && checkParts(parts, key(id), { etag: image.etag, size: image.size }, 256 * 1024);
    },
  ],
  [
    "copy",
    async ({ bucket, parts, id }) => {
      const image = await bucket.head(key(id));
      return image !== null && parts.copy(key(id), copyKey(key(id)), image.etag);
    },
  ],
  // 同じ計算を、自分を呼んで分けて行う場合と、1 回の実行でまとめて行う場合
  [
    "spin-apart",
    async ({ parts }) => {
      let sum = 0;
      for (let i = 0; i < SPINS; i++) sum += await parts.spin();
      return Number.isInteger(sum);
    },
  ],
  [
    "spin-together",
    async () => {
      let sum = 0;
      for (let i = 0; i < SPINS; i++) sum += spin();
      return Number.isInteger(sum);
    },
  ],
]);
