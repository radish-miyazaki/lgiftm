// 画像を置く処理と返す処理を、Miniflare の R2 で動かす。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Miniflare } from "miniflare";
import { Result$Error$0, Result$isOk, Result$Ok } from "../../build/dev/javascript/server/gleam.mjs";
import { serve as serveImage } from "../../build/dev/javascript/server/server/delivery.mjs";
import { clean_uploads } from "../../build/dev/javascript/server/server/image/cleanup.mjs";
import { copy } from "../../build/dev/javascript/server/server/image/upload.mjs";
import { backend, migrate } from "../server/backend.ts";
import { createChecked } from "../server/image/checked.ts";
import { checkRange, publish, storeGif, UploadError$isImageExists } from "../server/image_upload.ts";

const miniflare = new Miniflare({
  workers: [
    {
      config: {
        name: "test",
        compatibilityDate: "2026-12-16",
        manifest: { mainModule: "index.js", modules: { "index.js": { type: "esm", contents: "export default {}" } } },
        env: { UPLOADS: { type: "r2", name: "uploads" }, IMAGES: { type: "r2", name: "images" } },
      },
    },
  ],
});
after(() => miniflare.dispose());
const { UPLOADS: uploads, IMAGES: images } = await miniflare.getBindings<{ UPLOADS: R2Bucket; IMAGES: R2Bucket }>();

// 4 色のカラーテーブル
const COLORS = Array(12).fill(0);
// 16x16、1 コマの GIF。delay だけを変えて、同じ大きさで中身の違う GIF を作る
const gif = (delay: number) =>
  Uint8Array.of(
    ...[...new TextEncoder().encode("GIF89a"), 16, 0, 16, 0, 0, 0, 0],
    ...[0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0],
    ...[0x21, 0xf9, 4, 4, delay, 0, 0, 0],
    ...[0x2c, 0, 0, 0, 0, 16, 0, 16, 0, 0x81, ...COLORS, 2, 2, 0x4c, 1, 0, 0x3b],
  );

// Miniflare が Node に返すストリームは、checkRange が使う BYOB で読めないので、読めるストリームに移す
const readable: Parameters<typeof checkRange>[0] = {
  async get(key, options) {
    const image: Awaited<ReturnType<typeof readable.get>> = await uploads.get(key, options);
    if (!image?.body) return image;
    return { version: image.version, body: new Blob([await new Response(image.body).arrayBuffer()]).stream() };
  },
};

const store = (key: string, bytes: Uint8Array<ArrayBuffer>) =>
  storeGif({
    body: new Blob([bytes]).stream(),
    size: bytes.length,
    key,
    uploads: {
      // R2 は長さの分からないストリームを受け取らないので、Node からは中身を渡す
      put: async (name, body, options) => uploads.put(name, await new Response(body).arrayBuffer(), options),
      delete: (name) => uploads.delete(name),
    },
    images,
    steps: {
      checkRange: (image, progress) => checkRange(readable, image, progress),
      publish: (image) => publish(uploads, images, image),
    },
  });
const serve = (key: string, headers: Record<string, string> = {}, method = "GET") =>
  serveImage(new Request(`https://example.com/${key}`, { method, headers }), images);

test("GIF を確かめて公開用に写し、同じキーの別の画像では上書きしない", async () => {
  const key = "i/abcdefghijklmnopqrstuvwx01.gif";
  assert.equal(Result$isOk(await store(key, gif(5))), true);
  assert.equal(await uploads.head(key), null);
  // 応答が届かずに、同じ画像が送り直されたとき
  assert.equal(Result$isOk(await store(key, gif(5))), true);

  const other = await store(key, gif(6));
  assert.equal(!Result$isOk(other) && UploadError$isImageExists(Result$Error$0(other)), true);
  assert.deepEqual(new Uint8Array(await (await serve(key)).arrayBuffer()), gif(5));
});

test("検査前の画像が置き直されていたら、写さない", async () => {
  const key = "i/abcdefghijklmnopqrstuvwx02.gif";
  const old = await uploads.put(key, gif(5));
  assert.ok(old);
  await uploads.put(key, gif(5));
  await assert.rejects(
    publish(uploads, images, { key, etag: old.etag, version: old.version, size: old.size }),
    /替わっている/,
  );
  assert.equal(await images.head(key), null);
});

test("公開用の画像に、渡した情報を付ける", async () => {
  const key = "i/abcdefghijklmnopqrstuvwx04.gif";
  const metadata = { account_id: "7", phrase: "ship-it", copied_at: "1800000000" };
  const uploadKey = "upload/abcdefghijklmnopqrstuvwx04.gif";
  const stored = await uploads.put(uploadKey, gif(5));
  assert.ok(stored);
  const { etag, version, size } = stored;
  assert.equal(
    await copy(
      uploads,
      images,
      JSON.stringify({ upload: { key: uploadKey, etag, version, size }, image_key: key, metadata }),
    ),
    '{"done":true}',
  );
  const image = await images.head(key);
  assert.deepEqual(image?.customMetadata, metadata);
  assert.equal(image?.httpMetadata?.contentType, "image/gif");
});

test("古い検査前の画像だけを消し、公開用の bucket を渡しても、何も消さない", async () => {
  const names = ["upload/a.gif", "upload/b.gif"];
  for (const name of names) await uploads.put(name, gif(5));
  await images.put("i/abcdefghijklmnopqrstuvwx05.gif", gif(5));
  const now = Math.floor(Date.now() / 1000);
  const database = await backend.connect();
  await migrate(database);
  const remaining = async () => (await uploads.list({ prefix: "upload/" })).objects.map(({ key }) => key);
  assert.deepEqual(await clean_uploads(uploads, await createChecked(database, now)), Result$Ok(0));
  const kept = await remaining();
  assert.ok(names.every((name) => kept.includes(name)));
  const later = await createChecked(database, now + 2 * 3600);
  assert.equal(Result$isOk(await clean_uploads(uploads, later)), true);
  assert.deepEqual(await remaining(), []);
  assert.deepEqual(await clean_uploads(images, later), Result$Ok(0));
  assert.ok(await images.head("i/abcdefghijklmnopqrstuvwx05.gif"));
});

test("R2 の ETag で、変わっていない画像に 304 を返す", async () => {
  const key = "i/abcdefghijklmnopqrstuvwx03.gif";
  assert.equal((await serve(key)).status, 404);
  await images.put(key, gif(5));
  const response = await serve(key);
  const etag = response.headers.get("etag")!;
  await response.arrayBuffer();
  assert.equal((await serve(key, {}, "HEAD")).headers.get("content-length"), String(gif(5).length));

  const cases: [string, number][] = [
    [etag, 304],
    [`W/${etag}`, 304],
    [`"other", ${etag}`, 304],
    ["*", 304],
    ['"other"', 200],
    // 形の崩れた値
    ["etag", 200],
  ];
  for (const [value, status] of cases) {
    const { status: actual, body } = await serve(key, { "if-none-match": value });
    await body?.cancel();
    assert.equal(actual, status, value);
  }
});
