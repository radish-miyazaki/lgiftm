// 画像を置く処理を、テストから呼びやすい形にする。R2 か自分の呼び出しの失敗は、例外にする
import { type ImageId$, parse } from "../../build/dev/javascript/core/core/image_id.mjs";
import {
  type Result,
  Result$Error,
  Result$Error$0,
  Result$isOk,
  Result$Ok,
  Result$Ok$0,
} from "../../build/dev/javascript/server/gleam.mjs";
import type { Gif$ } from "../../build/dev/javascript/server/server/image/gif.mjs";
import type { CompletionError$ } from "../../build/dev/javascript/server/server/image/publication.mjs";
import {
  type DraftError$,
  DraftError$isInvalidSize,
  draft,
  type StoreError$,
  StoreError$isStoreFailed,
  StoreError$StoreFailed$reason,
} from "../../build/dev/javascript/server/server/image/publish.mjs";
import { Request$Request } from "../../build/dev/javascript/server/server/image/record.mjs";
import {
  check,
  check_range,
  copy,
  delete$,
  put,
  Steps$Steps,
  store,
} from "../../build/dev/javascript/server/server/image/upload.mjs";
import type { Bucket } from "../../build/dev/javascript/server/server/platform/r2.ts";

export {
  StoreError$isImageExists as UploadError$isImageExists,
  StoreError$isInvalidGif as UploadError$isInvalidGif,
  StoreError$isSizeMismatch as UploadError$isSizeMismatch,
} from "../../build/dev/javascript/server/server/image/publish.mjs";

type Stored = { etag: string; size: number };
type Uploaded = Stored & { version: string };
type PutOptions = { httpMetadata: { contentType: string } };
type Image = Uploaded & { key: string };
type Progress = { offset: number; width: number; height: number; frameCount: number; isInImage: boolean };

export type UploadBucket = {
  put(key: string, value: ReadableStream, options: PutOptions): Promise<Uploaded>;
  get(
    key: string,
    options: { onlyIf: { etagMatches: string }; range?: { offset: number; length: number } },
  ): ReturnType<Bucket["get"]>;
  delete(key: string): Promise<void>;
};
export type PublicBucket = {
  put(key: string, value: ReadableStream, options: PutOptions & { onlyIf: Headers }): Promise<Stored | null>;
  head(key: string): Promise<Stored | null>;
};
export type Steps = {
  checkRange(image: Image, progress: Progress): Promise<Progress | undefined>;
  publish(image: Image): Promise<boolean>;
};
export type UploadError$ = StoreError$ | DraftError$;

export const UploadError$isInvalidSize = (error: unknown): boolean => DraftError$isInvalidSize(error);

const unused = async () => {
  throw new Error("使わないはずの呼び出し");
};

// テストのキーは、検査前でも公開用と同じ i/ で始まる
const toUploadKey = (key: string) => key.replace(/^i\//, "upload/");
const toTestKey = (key: string) => key.replace(/^upload\//, "i/");

const toUploads = (bucket: Partial<UploadBucket>): Bucket => ({
  async put(key, value, options) {
    if (!bucket.put || typeof value === "string") return unused();
    return bucket.put(toTestKey(key), value, options);
  },
  async get(key, options) {
    if (!bucket.get || !options) return unused();
    return bucket.get(toTestKey(key), options);
  },
  delete: async (key) => (bucket.delete && typeof key === "string" ? bucket.delete(toTestKey(key)) : unused()),
  head: unused,
  list: unused,
});
const withVersion = (stored: Stored | null) => stored && { etag: stored.etag, size: stored.size, version: "" };
const toImages = (bucket: Partial<PublicBucket>): Bucket => ({
  async put(key, value, { httpMetadata, onlyIf }) {
    if (!bucket.put || !onlyIf || typeof value === "string") return unused();
    return withVersion(await bucket.put(key, value, { httpMetadata, onlyIf }));
  },
  head: async (key) => (bucket.head ? withVersion(await bucket.head(key)) : unused()),
  get: unused,
  delete: unused,
  list: unused,
});

// 自分を呼ぶときに渡す文字列と返る文字列を、オブジェクトに直す
// progress は、範囲を確かめるときだけある
type Input = {
  upload: Image;
  progress: { offset: number; width: number; height: number; frame_count: number; is_in_image: boolean };
};
type Answer<T> = { done: T } | { failed: string };

const toInput = (upload: Image, progress: Progress): Input => {
  const { frameCount, isInImage, ...rest } = progress;
  return {
    upload: { ...upload, key: toUploadKey(upload.key) },
    progress: { ...rest, frame_count: frameCount, is_in_image: isInImage },
  };
};
const toProgress = ({ frame_count, is_in_image, ...rest }: Input["progress"]): Progress => ({
  ...rest,
  frameCount: frame_count,
  isInImage: is_in_image,
});

function read<T>(output: string): T {
  const answer: Answer<T> = JSON.parse(output);
  if ("failed" in answer) throw new Error(answer.failed);
  return answer.done;
}
const done = (value: unknown) => JSON.stringify({ done: value });

export async function checkRange(
  uploads: Pick<UploadBucket, "get">,
  image: Image,
  progress: Progress,
): Promise<Progress | undefined> {
  const output = await check_range(toUploads(uploads), JSON.stringify(toInput(image, progress)));
  const next = read<Input["progress"] | null>(output);
  return next ? toProgress(next) : undefined;
}

export const publish = async (
  uploads: Pick<UploadBucket, "get">,
  images: Pick<PublicBucket, "put">,
  image: Image,
): Promise<boolean> =>
  read<boolean>(
    await copy(
      toUploads(uploads),
      toImages(images),
      JSON.stringify({ upload: { ...image, key: toUploadKey(image.key) }, image_key: image.key, metadata: {} }),
    ),
  );

function toId(key: string): ImageId$ {
  const id = parse(/^i\/(.+)\.gif$/.exec(key)?.[1] ?? "");
  if (!Result$isOk(id)) throw new Error(`画像のキーではない: ${key}`);
  return Result$Ok$0(id)!;
}

type StoreInput = {
  body: ReadableStream;
  size: number;
  key: string;
  uploads: Pick<UploadBucket, "put" | "delete">;
  images: Pick<PublicBucket, "head">;
  steps: Steps;
};

export async function storeGif({
  body,
  size,
  key,
  uploads,
  images,
  steps,
}: StoreInput): Promise<Result<Gif$, UploadError$>> {
  const requestKey = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
  const drafted = draft(7, requestKey, "lgtm", size);
  if (!Result$isOk(drafted)) return Result$Error(Result$Error$0(drafted)!);

  const id = toId(key);
  const upload = await put(toUploads(uploads), id, body);
  if (!Result$isOk(upload)) throw new Error(Result$Error$0(upload));
  const run = store(
    Result$Ok$0(upload)!,
    toUploads(uploads),
    toImages(images),
    Steps$Steps(
      (input) =>
        check(input, async (range) => {
          const { upload, progress }: Input = JSON.parse(range);
          const next = await steps.checkRange({ ...upload, key: toTestKey(upload.key) }, toProgress(progress));
          return done(next ? toInput(upload, next).progress : null);
        }),
      async (input) => {
        const { upload }: Input = JSON.parse(input);
        return done(await steps.publish({ ...upload, key: toTestKey(upload.key) }));
      },
    ),
    () => 1_800_000_000,
  );
  const proceed = async (): Promise<Result<undefined, CompletionError$>> => Result$Ok(undefined);
  const result = await run(id, Request$Request(7, requestKey, "lgtm", size), proceed);
  const error = Result$isOk(result) ? undefined : Result$Error$0(result)!;
  if (error && StoreError$isStoreFailed(error)) throw new Error(StoreError$StoreFailed$reason(error));
  // 公開中にした後の処理
  if (!error) await delete$(Result$Ok$0(upload)!, toUploads(uploads));
  return result;
}
