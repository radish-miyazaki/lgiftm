// GIF を R2 に保存し、R2 から返す。
import { BitArray$BitArray, type Result, Result$Error, Result$Error$0, Result$isOk } from "../gleam.mjs";
import type { Gif$ } from "./gif.mjs";
import { handle, key, route } from "./image.mjs";
import { check, check_size, type UploadError$ } from "./upload.mjs";

type ImageId = Parameters<typeof key>[0];
type Stored = { httpEtag: string; size: number };

// R2Bucket のうち、使うものだけ
export type Bucket = {
  // onlyIf に合わないときは、body のないものを返す
  get(key: string, options?: { onlyIf: Headers }): Promise<(Stored & { body?: ReadableStream }) | null>;
  head(key: string): Promise<Stored | null>;
  put(key: string, value: Uint8Array, options: { httpMetadata: { contentType: string } }): Promise<unknown>;
};

const CONTENT_TYPE = "image/gif";

function findSizeError(length: number): UploadError$ | undefined {
  const result = check_size(length);
  return Result$isOk(result) ? undefined : Result$Error$0(result);
}

// workers-types の read には、min がない
type BodyReader = {
  read(view: Uint8Array, options: { min: number }): Promise<{ done: boolean; value?: Uint8Array | undefined }>;
  cancel(): Promise<void>;
};

// 本文は細かく分かれて届く。読む回数を減らすように、この長さがたまるまで待つ
const READ_BYTES = 65_536;

// 長すぎる本文は、最後まで読まずにやめる
async function readBody(request: Request): Promise<Uint8Array | UploadError$> {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  const error = Number.isSafeInteger(declared) ? findSizeError(declared) : undefined;
  if (error) return error;

  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader: BodyReader | undefined = request.body?.getReader({ mode: "byob" });
  let isDone = !reader;
  while (reader && !isDone) {
    const { done, value } = await reader.read(new Uint8Array(READ_BYTES), { min: READ_BYTES });
    isDone = done;
    // 最後の分は、done と一緒に返ることがある
    if (!value?.byteLength) continue;
    length += value.byteLength;
    const error = findSizeError(length);
    if (error) {
      await reader.cancel();
      return error;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// 確かめた GIF だけを保存する。同じキーの画像があれば上書きする。
// 本文の読み取りか R2 への保存が失敗したら、例外を投げる
export async function storeGif(
  request: Request,
  bucket: Pick<Bucket, "put">,
  id: ImageId,
): Promise<Result<Gif$, UploadError$>> {
  const bytes = await readBody(request);
  if (!(bytes instanceof Uint8Array)) return Result$Error(bytes);
  const result = check(BitArray$BitArray(bytes));
  if (Result$isOk(result)) await bucket.put(key(id), bytes, { httpMetadata: { contentType: CONTENT_TYPE } });
  return result;
}

const imageHeaders = ({ httpEtag }: Stored) => ({
  "cache-control": "public, max-age=86400",
  "content-security-policy": "default-src 'none'; sandbox",
  "content-type": CONTENT_TYPE,
  etag: httpEtag,
  "x-content-type-options": "nosniff",
});

const empty = (status: number) =>
  new Response(null, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

// "…" か W/"…" をカンマで並べたもの、または *
const ETAGS = /^(?:\*|(?:W\/)?"[!#-~]*"(?:[ \t]*,[ \t]*(?:W\/)?"[!#-~]*")*)$/;

// 形の崩れた If-None-Match を渡すと R2 の get が例外を投げるので、条件を付けずに読む
function createGetOptions(request: Request) {
  const etags = request.headers.get("if-none-match");
  return etags !== null && ETAGS.test(etags) ? { onlyIf: new Headers({ "if-none-match": etags }) } : undefined;
}

// get か head のどちらかを呼び、例外なら 503 を返して終える
export async function serveImage(request: Request, bucket: Pick<Bucket, "get" | "head">): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  try {
    return await handle<Promise<Response>>(
      route(request.method, pathname, search),
      async (key) => {
        const image = await bucket.get(key, createGetOptions(request));
        if (!image) return empty(404);
        const headers = imageHeaders(image);
        return image.body ? new Response(image.body, { headers }) : new Response(null, { status: 304, headers });
      },
      async (key) => {
        const image = await bucket.head(key);
        if (!image) return empty(404);
        return new Response(null, { headers: { ...imageHeaders(image), "content-length": String(image.size) } });
      },
      async () => empty(404),
    );
  } catch (error) {
    console.error("R2 から画像を読めない", error);
    return empty(503);
  }
}
