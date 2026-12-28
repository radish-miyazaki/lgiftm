// 保存の処理を段階に分けたものと、別の書き方。測り終えたら消す
import { BitArray$BitArray, Result$isOk } from "../gleam.mjs";
import { type Bucket, storeGif } from "./image_storage.ts";
import { key } from "./image.mjs";
import { check, check_size } from "./upload.mjs";

type ImageId = Parameters<typeof key>[0];
type PutOptions = Parameters<Bucket["put"]>[2];

export type TrialBucket = Bucket & {
  put(key: string, value: ReadableStream, options: PutOptions): Promise<unknown>;
};
type Input = { request: Request; bucket: TrialBucket; id: ImageId };

// workers-types の read には、min がない
type Reader = {
  read(view: Uint8Array, options: { min: number }): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
};

const PART_BYTES = 65_536;
const OPTIONS: PutOptions = { httpMetadata: { contentType: "image/gif" } };

const isGif = (bytes: Uint8Array) => Result$isOk(check(BitArray$BitArray(bytes)));

function openBody(request: Request): { body: ReadableStream; size: number } {
  const size = Number(request.headers.get("content-length") ?? Number.NaN);
  if (!request.body || !Number.isSafeInteger(size) || !Result$isOk(check_size(size))) {
    throw new Error("本文がないか、長さが合わない");
  }
  return { body: request.body, size };
}

// 保存と同じ長さに分けて読む
async function readParts(body: ReadableStream, use: (part: Uint8Array) => void | Promise<void>): Promise<void> {
  const reader: Reader = body.getReader({ mode: "byob" });
  let isDone = false;
  while (!isDone) {
    const { done, value } = await reader.read(new Uint8Array(PART_BYTES), { min: PART_BYTES });
    isDone = done;
    if (value?.byteLength) await use(value);
  }
}

// 全体を 1 回で読む
async function readAtOnce(body: ReadableStream, size: number): Promise<Uint8Array> {
  const reader: Reader = body.getReader({ mode: "byob" });
  const { value } = await reader.read(new Uint8Array(size), { min: size });
  if (value?.byteLength !== size) throw new Error("本文が途中で終わった");
  return value;
}

// 種類の名前と処理。GIF として受け取れなければ false を返す
export const trials = new Map<string, (input: Input) => Promise<boolean>>([
  [
    "receive",
    async ({ request }) => {
      await readParts(openBody(request).body, () => {});
      return true;
    },
  ],
  // いまの保存から、R2 への書き込みだけを除く
  ["check", async ({ request, id }) => Result$isOk(await storeGif(request, { put: async () => null }, id))],
  [
    "receive-at-once",
    async ({ request }) => {
      const { body, size } = openBody(request);
      await readAtOnce(body, size);
      return true;
    },
  ],
  [
    "store-at-once",
    async ({ request, bucket, id }) => {
      const { body, size } = openBody(request);
      const bytes = await readAtOnce(body, size);
      if (!isGif(bytes)) return false;
      await bucket.put(key(id), bytes, OPTIONS);
      return true;
    },
  ],
  // 本文を読まずに、そのまま R2 に渡す
  [
    "store-stream",
    async ({ request, bucket, id }) => {
      await bucket.put(key(id), openBody(request).body, OPTIONS);
      return true;
    },
  ],
  // 分けて読みながら R2 に流す。中身は確かめない
  [
    "store-parts",
    async ({ request, bucket, id }) => {
      const { body, size } = openBody(request);
      const { readable, writable } = new FixedLengthStream(size);
      const writer = writable.getWriter();
      const send = async () => {
        await readParts(body, (part) => writer.write(part));
        await writer.close();
      };
      await Promise.all([bucket.put(key(id), readable, OPTIONS), send()]);
      return true;
    },
  ],
  // R2 に置いてある画像を読んで確かめる
  [
    "check-stored",
    async ({ bucket, id }) => {
      const image = await bucket.get(key(id));
      return image?.body ? isGif(await readAtOnce(image.body, image.size)) : false;
    },
  ],
]);
