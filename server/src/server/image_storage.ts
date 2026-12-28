// 公開中の画像を、R2 から返す。
import { handle, route } from "./image.mjs";

type Stored = { httpEtag: string; size: number };

// R2Bucket のうち、使うものだけ
export type Bucket = {
  // onlyIf に合わないときは、body のないものを返す
  get(key: string, options?: { onlyIf: Headers }): Promise<(Stored & { body?: ReadableStream }) | null>;
  head(key: string): Promise<Stored | null>;
};

const CONTENT_TYPE = "image/gif";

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
