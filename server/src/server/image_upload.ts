// GIF を検査前の bucket に置き、範囲ごとに確かめてから、公開用の bucket に写す。
// 1 回の実行で使える CPU 時間は短いので、Worker が自分を呼び、範囲ごとに別の実行で確かめる。
import { BitArray$BitArray, type Result, Result$Error, Result$Error$0, Result$isOk, Result$Ok$0 } from "../gleam.mjs";
import {
  check_range,
  finish,
  type Gif$,
  Progress$Progress,
  Progress$Progress$frame_count,
  Progress$Progress$height,
  Progress$Progress$is_in_image,
  Progress$Progress$offset,
  Progress$Progress$width,
  type Progress$,
  start,
} from "./image/gif.mjs";
import {
  check_size,
  type UploadError$,
  UploadError$ImageExists,
  UploadError$InvalidGif,
  UploadError$SizeMismatch,
} from "./upload.mjs";

type Stored = { etag: string; size: number };
// version は、置くたびに変わる値
type Uploaded = Stored & { version: string };
type PutOptions = { httpMetadata: { contentType: string } };

// R2Bucket のうち、使うものだけ
export type UploadBucket = {
  put(key: string, value: ReadableStream, options: PutOptions): Promise<Uploaded>;
  // onlyIf に合わないときは、body のないものを返す
  get(
    key: string,
    options: { onlyIf: { etagMatches: string }; range?: { offset: number; length: number } },
  ): Promise<{ version: string; body?: ReadableStream } | null>;
  delete(key: string): Promise<void>;
};
export type PublicBucket = {
  // onlyIf に合わないときは、置かずに null を返す
  put(key: string, value: ReadableStream, options: PutOptions & { onlyIf: Headers }): Promise<Stored | null>;
  head(key: string): Promise<Stored | null>;
};

type Image = Uploaded & { key: string };

// Gleam の型の値は、Worker を呼ぶときに渡せないので、gif.gleam の Progress と同じ値を普通のオブジェクトで持つ
type Progress = { offset: number; width: number; height: number; frameCount: number; isInImage: boolean };

// 自分を呼ぶ入口。1 回呼ぶごとに、別の実行になる
export type Steps = {
  checkRange(image: Image, progress: Progress): Promise<Progress | undefined>;
  publish(image: Image): Promise<boolean>;
};

const fromGleam = (progress: Progress$): Progress => ({
  offset: Progress$Progress$offset(progress),
  width: Progress$Progress$width(progress),
  height: Progress$Progress$height(progress),
  frameCount: Progress$Progress$frame_count(progress),
  isInImage: Progress$Progress$is_in_image(progress),
});
const toGleam = ({ offset, width, height, frameCount, isInImage }: Progress) =>
  Progress$Progress(offset, width, height, frameCount, isInImage);

const RANGE_BYTES = 512 * 1024;
const PUT_OPTIONS = { httpMetadata: { contentType: "image/gif" } };

// workers-types の read には、min がない
type Reader = {
  read(view: Uint8Array, options: { min: number }): Promise<{ value?: Uint8Array | undefined }>;
};

// 確かめている途中で、画像が消えたか、別の画像に替わったら、例外を投げる
async function openUpload(
  bucket: Pick<UploadBucket, "get">,
  { key, etag, version }: Image,
  range?: { offset: number; length: number },
) {
  const image = await bucket.get(key, { onlyIf: { etagMatches: etag }, ...(range && { range }) });
  if (!image?.body || image.version !== version) throw new Error("検査前の画像がないか、替わっている");
  return image.body;
}

// progress の続きを 1 つの範囲だけ確かめ、次に引き継ぐ値を返す。形が違えば undefined を返す
export async function checkRange(
  bucket: Pick<UploadBucket, "get">,
  image: Image,
  progress: Progress,
): Promise<Progress | undefined> {
  const { offset } = progress;
  const length = Math.min(RANGE_BYTES, image.size - offset);
  const body = await openUpload(bucket, image, { offset, length });
  const reader: Reader = body.getReader({ mode: "byob" });
  const { value } = await reader.read(new Uint8Array(length), { min: length });
  if (value?.byteLength !== length) throw new Error("範囲が途中で終わった");

  const result = check_range(BitArray$BitArray(value), toGleam(progress), image.size);
  const next = Result$isOk(result) ? Result$Ok$0(result) : undefined;
  if (next) return fromGleam(next);
  console.warn("GIF の形が違う", Result$Error$0(result));
  return undefined;
}

// 公開用の bucket に写す。同じキーの画像があれば、置かずに false を返す
export async function publish(
  uploads: Pick<UploadBucket, "get">,
  images: Pick<PublicBucket, "put">,
  image: Image,
): Promise<boolean> {
  const body = await openUpload(uploads, image);
  const onlyIf = new Headers({ "if-none-match": "*" });
  return (await images.put(image.key, body, { ...PUT_OPTIONS, onlyIf })) !== null;
}

type Input = {
  body: ReadableStream;
  // Content-Length の値
  size: number;
  key: string;
  uploads: Pick<UploadBucket, "put" | "delete">;
  images: Pick<PublicBucket, "head">;
  steps: Steps;
};

// 全部の範囲を確かめ終わるまで、公開用の bucket には置かない。
// R2 か自分の呼び出しが失敗したら、例外を投げる。検査前の画像は残るが、同じキーで送り直せる
export async function storeGif({
  body,
  size,
  key,
  uploads,
  images,
  steps,
}: Input): Promise<Result<Gif$, UploadError$>> {
  const sizeResult = check_size(size);
  const sizeError = Result$isOk(sizeResult) ? undefined : Result$Error$0(sizeResult);
  if (sizeError) return Result$Error(sizeError);

  const { etag, version, size: storedSize } = await uploads.put(key, body, PUT_OPTIONS);
  const result = await checkAndPublish({ key, etag, version, size: storedSize }, size, images, steps);
  // 残っても公開されず、後で片付けられるので、消せなくても結果は変えない
  await uploads.delete(key).catch((error) => console.error("検査前の画像を消せない", error));
  return result;
}

async function checkAndPublish(
  image: Image,
  declaredSize: number,
  images: Pick<PublicBucket, "head">,
  steps: Steps,
): Promise<Result<Gif$, UploadError$>> {
  if (image.size !== declaredSize) return Result$Error(UploadError$SizeMismatch());

  let progress = fromGleam(start);
  while (progress.offset < image.size) {
    const next = await steps.checkRange(image, progress);
    if (!next) return Result$Error(UploadError$InvalidGif());
    progress = next;
  }
  const gif = finish(toGleam(progress), image.size);
  if (!Result$isOk(gif)) {
    console.warn("GIF の形が違う", Result$Error$0(gif));
    return Result$Error(UploadError$InvalidGif());
  }

  if (!(await steps.publish(image))) {
    // 前に写し終えて、応答だけが届かなかったときは、同じ画像がある
    const existing = await images.head(image.key);
    if (existing?.etag !== image.etag || existing.size !== image.size) return Result$Error(UploadError$ImageExists());
  }
  return gif;
}
