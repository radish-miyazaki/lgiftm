// 中身を覚える偽の bucket と、発行できる GIF。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Bucket } from "../../../build/dev/javascript/server/server/platform/r2.ts";

// 4 色のカラーテーブル
const COLORS = Array(12).fill(0);
// 16×17 で 2 コマの GIF
const FRAME = [
  ...[0x21, 0xf9, 4, 4, 5, 0, 0, 0],
  ...[0x2c, 0, 0, 0, 0, 16, 0, 16, 0, 0x81, ...COLORS, 2, 2, 0x4c, 1, 0],
];
export const GIF = Uint8Array.of(
  ...new TextEncoder().encode("GIF89a"),
  ...[16, 0, 17, 0, 0, 0, 0],
  ...[0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0],
  ...FRAME,
  ...FRAME,
  0x3b,
);

// 確かめる範囲を 2 つに分ける長さの GIF。画像データの 255 バイトのブロックが、範囲の境目をまたぐ
const BLOCKS = Array.from({ length: 4200 }, () => [255, ...Array(255).fill(0x4c)]).flat();
export const LARGE_GIF = Uint8Array.from([...GIF.subarray(0, 32), ...FRAME.slice(0, -4), ...BLOCKS, 0, 0x3b]);

type Stored = { bytes: Uint8Array; version: string; metadata: Record<string, string> | undefined };

export const md5 = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("hex");

// calls に、呼ばれた順に「名前.操作」を足す
export function createBucket(name: string, calls: string[]) {
  const objects = new Map<string, Stored>();
  let count = 0;
  const describe = ({ bytes, version }: Stored) => ({ etag: md5(bytes), version, size: bytes.length });
  const bucket: Bucket = {
    async put(key, value, { httpMetadata, customMetadata, onlyIf }) {
      calls.push(`${name}.put`);
      assert.equal(httpMetadata.contentType, "image/gif");
      const bytes = new Uint8Array(await new Response(value).arrayBuffer());
      if (onlyIf?.get("if-none-match") === "*" && objects.has(key)) return null;
      const stored = { bytes, version: `${name}-${++count}`, metadata: customMetadata };
      objects.set(key, stored);
      return describe(stored);
    },
    async get(key, options) {
      assert.ok(options);
      const { onlyIf, range = { offset: 0, length: Infinity } } = options;
      calls.push(`${name}.get`);
      const stored = objects.get(key);
      if (!stored) return null;
      if (md5(stored.bytes) !== onlyIf.etagMatches) return { version: stored.version };
      const bytes = stored.bytes.slice(range.offset, range.offset + range.length);
      return { version: stored.version, body: new Blob([bytes]).stream() };
    },
    async head(key) {
      calls.push(`${name}.head`);
      const stored = objects.get(key);
      return stored ? describe(stored) : null;
    },
    async delete(key) {
      calls.push(`${name}.delete`);
      assert.ok(typeof key === "string");
      objects.delete(key);
    },
    list: async () => assert.fail(),
  };
  return { bucket, objects };
}
